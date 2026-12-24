#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Env, String,
};

const PERSISTENT_TTL_THRESHOLD: u32 = 17_280; // ~1 day of ledgers
const PERSISTENT_TTL_EXTEND_TO: u32 = 518_400; // ~30 days of ledgers

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    InvalidCap = 1,
    InvalidExpiry = 2,
    InvalidAmount = 3,
    AllowanceNotFound = 4,
    AllowanceRevoked = 5,
    AllowanceExpired = 6,
    ExceedsPerTxCap = 7,
    ExceedsTotalCap = 8,
    RecipientNotAllowed = 9,
    DuplicateLinkPayment = 10,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Allowance {
    pub payer: Address,
    pub agent: Address,
    pub token: Address,
    pub max_total: i128,
    pub max_per_tx: i128,
    pub spent: i128,
    /// Unix timestamp in seconds; 0 means no expiry.
    pub expires_at: u64,
    pub recipient_filter: Option<Address>,
    pub single_use_only: bool,
    pub revoked: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LinkTotal {
    pub total_paid: i128,
    pub payment_count: u32,
    pub last_paid_at: u64,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Allowance(Address, Address, Address),               // (payer, agent, token)
    PayerLinkPaid(Address, Address, Address, String),   // (payer, recipient, token, payment_id)
    LinkTotal(Address, Address, String),                // (recipient, token, payment_id)
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AllowanceGranted {
    #[topic]
    pub payer: Address,
    #[topic]
    pub agent: Address,
    pub token: Address,
    pub max_total: i128,
    pub max_per_tx: i128,
    pub expires_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LinkPaid {
    #[topic]
    pub payment_id: String,
    #[topic]
    pub payer: Address,
    pub agent: Address,
    pub recipient: Address,
    pub token: Address,
    pub amount: i128,
    pub remaining: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AllowanceRevoked {
    #[topic]
    pub payer: Address,
    #[topic]
    pub agent: Address,
    pub token: Address,
}

#[contract]
pub struct LinkdAgentAllowance;

#[contractimpl]
impl LinkdAgentAllowance {
    /// Payer grants a capped, optionally expiring spending delegation to an AI agent.
    ///
    /// Non-custodial: funds remain in `payer`'s wallet. Before the agent spends,
    /// `payer` also approves this contract on the SEP-41 token (e.g. USDC) via
    /// `token.approve(payer, contract_id, max_total, live_until_ledger)`.
    pub fn grant_allowance(
        env: Env,
        payer: Address,
        agent: Address,
        token: Address,
        max_total: i128,
        max_per_tx: i128,
        expires_at: u64,
        recipient_filter: Option<Address>,
        single_use_only: bool,
    ) -> Result<Allowance, Error> {
        payer.require_auth();

        if max_total <= 0 || max_per_tx <= 0 || max_per_tx > max_total {
            return Err(Error::InvalidCap);
        }
        if expires_at != 0 && expires_at <= env.ledger().timestamp() {
            return Err(Error::InvalidExpiry);
        }

        let allowance = Allowance {
            payer: payer.clone(),
            agent: agent.clone(),
            token: token.clone(),
            max_total,
            max_per_tx,
            spent: 0,
            expires_at,
            recipient_filter,
            single_use_only,
            revoked: false,
        };

        let key = DataKey::Allowance(payer.clone(), agent.clone(), token.clone());
        env.storage().persistent().set(&key, &allowance);
        env.storage()
            .persistent()
            .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_TTL_EXTEND_TO);

        AllowanceGranted {
            payer,
            agent,
            token,
            max_total,
            max_per_tx,
            expires_at,
        }
        .publish(&env);

        Ok(allowance)
    }

    /// Agent settles a Linkd payment link within the payer's on-chain delegation bounds.
    /// Moves tokens directly from `payer` to `recipient` via SEP-41 `transfer_from`.
    /// Returns the remaining total allowance in stroops.
    pub fn pay_link(
        env: Env,
        payer: Address,
        agent: Address,
        token: Address,
        recipient: Address,
        amount: i128,
        payment_id: String,
        single_use: bool,
    ) -> Result<i128, Error> {
        agent.require_auth();

        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }

        let key = DataKey::Allowance(payer.clone(), agent.clone(), token.clone());
        let mut allowance: Allowance = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::AllowanceNotFound)?;

        if allowance.revoked {
            return Err(Error::AllowanceRevoked);
        }
        if allowance.expires_at != 0 && env.ledger().timestamp() > allowance.expires_at {
            return Err(Error::AllowanceExpired);
        }
        if amount > allowance.max_per_tx {
            return Err(Error::ExceedsPerTxCap);
        }

        let next_spent = allowance
            .spent
            .checked_add(amount)
            .ok_or(Error::ExceedsTotalCap)?;
        if next_spent > allowance.max_total {
            return Err(Error::ExceedsTotalCap);
        }

        if let Some(ref allowed_recipient) = allowance.recipient_filter {
            if allowed_recipient != &recipient {
                return Err(Error::RecipientNotAllowed);
            }
        }

        // Payer-enforced single_use_only policy cannot be bypassed by an untrusted agent.
        // Keyed per (payer, recipient, token, payment_id) so an unrelated attacker's
        // tiny payment cannot block legitimate payers from settling the link.
        let enforce_single_use = allowance.single_use_only || single_use;
        if enforce_single_use {
            let link_key = DataKey::PayerLinkPaid(
                payer.clone(),
                recipient.clone(),
                token.clone(),
                payment_id.clone(),
            );
            if env.storage().persistent().has(&link_key) {
                return Err(Error::DuplicateLinkPayment);
            }
            env.storage().persistent().set(&link_key, &true);
            env.storage().persistent().extend_ttl(
                &link_key,
                PERSISTENT_TTL_THRESHOLD,
                PERSISTENT_TTL_EXTEND_TO,
            );
        }

        // Non-custodial transfer directly from payer to recipient using SEP-41 allowance.
        let token_client = token::Client::new(&env, &token);
        token_client.transfer_from(&env.current_contract_address(), &payer, &recipient, &amount);

        Self::record_link_total(&env, &recipient, &token, &payment_id, amount);

        allowance.spent = next_spent;
        let remaining = allowance.max_total - allowance.spent;

        env.storage().persistent().set(&key, &allowance);
        env.storage()
            .persistent()
            .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_TTL_EXTEND_TO);

        LinkPaid {
            payment_id,
            payer,
            agent,
            recipient,
            token,
            amount,
            remaining,
        }
        .publish(&env);

        Ok(remaining)
    }

    /// Direct non-custodial payment signed by the payer (no prior approve() needed).
    /// Emits `LinkPaid` with `payment_id` directly on-chain so payment verification
    /// never depends on classic Horizon memos or relayer envelope metadata.
    pub fn pay_direct(
        env: Env,
        payer: Address,
        token: Address,
        recipient: Address,
        amount: i128,
        payment_id: String,
        single_use: bool,
    ) -> Result<(), Error> {
        payer.require_auth();

        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }

        if single_use {
            let link_key = DataKey::PayerLinkPaid(
                payer.clone(),
                recipient.clone(),
                token.clone(),
                payment_id.clone(),
            );
            if env.storage().persistent().has(&link_key) {
                return Err(Error::DuplicateLinkPayment);
            }
            env.storage().persistent().set(&link_key, &true);
            env.storage().persistent().extend_ttl(
                &link_key,
                PERSISTENT_TTL_THRESHOLD,
                PERSISTENT_TTL_EXTEND_TO,
            );
        }

        let token_client = token::Client::new(&env, &token);
        token_client.transfer(&payer, &recipient, &amount);

        Self::record_link_total(&env, &recipient, &token, &payment_id, amount);

        LinkPaid {
            payment_id,
            payer: payer.clone(),
            agent: payer,
            recipient,
            token,
            amount,
            remaining: 0,
        }
        .publish(&env);

        Ok(())
    }

    /// Payer revokes an agent's spending delegation immediately.
    pub fn revoke_allowance(
        env: Env,
        payer: Address,
        agent: Address,
        token: Address,
    ) -> Result<(), Error> {
        payer.require_auth();

        let key = DataKey::Allowance(payer.clone(), agent.clone(), token.clone());
        let mut allowance: Allowance = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::AllowanceNotFound)?;

        allowance.revoked = true;
        env.storage().persistent().set(&key, &allowance);
        env.storage()
            .persistent()
            .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_TTL_EXTEND_TO);

        AllowanceRevoked {
            payer,
            agent,
            token,
        }
        .publish(&env);

        Ok(())
    }

    /// Read current delegation state for (payer, agent, token).
    pub fn get_allowance(
        env: Env,
        payer: Address,
        agent: Address,
        token: Address,
    ) -> Option<Allowance> {
        let key = DataKey::Allowance(payer, agent, token);
        env.storage().persistent().get(&key)
    }

    /// Check whether a Linkd payment ID has received any verified contract payment
    /// for (recipient, token). Backwards-compatible 3-arg signature.
    pub fn is_link_paid(
        env: Env,
        recipient: Address,
        token: Address,
        payment_id: String,
    ) -> bool {
        Self::get_link_total(env, recipient, token, payment_id).total_paid > 0
    }

    /// Check whether a specific payer already settled a single-use payment ID
    /// for (recipient, token).
    pub fn has_payer_paid(
        env: Env,
        payer: Address,
        recipient: Address,
        token: Address,
        payment_id: String,
    ) -> bool {
        env.storage()
            .persistent()
            .get(&DataKey::PayerLinkPaid(payer, recipient, token, payment_id))
            .unwrap_or(false)
    }

    /// Read durable cumulative contract-routed payments for (recipient, token, payment_id).
    /// Stored persistently on-chain so payment verification survives RPC event pruning.
    pub fn get_link_total(
        env: Env,
        recipient: Address,
        token: Address,
        payment_id: String,
    ) -> LinkTotal {
        env.storage()
            .persistent()
            .get(&DataKey::LinkTotal(recipient, token, payment_id))
            .unwrap_or(LinkTotal {
                total_paid: 0,
                payment_count: 0,
                last_paid_at: 0,
            })
    }

    fn record_link_total(
        env: &Env,
        recipient: &Address,
        token: &Address,
        payment_id: &String,
        amount: i128,
    ) {
        let total_key = DataKey::LinkTotal(recipient.clone(), token.clone(), payment_id.clone());
        let prev = env
            .storage()
            .persistent()
            .get::<DataKey, LinkTotal>(&total_key)
            .unwrap_or(LinkTotal {
                total_paid: 0,
                payment_count: 0,
                last_paid_at: 0,
            });
        let next = LinkTotal {
            total_paid: prev.total_paid.saturating_add(amount),
            payment_count: prev.payment_count.saturating_add(1),
            last_paid_at: env.ledger().timestamp(),
        };
        env.storage().persistent().set(&total_key, &next);
        env.storage().persistent().extend_ttl(
            &total_key,
            PERSISTENT_TTL_THRESHOLD,
            PERSISTENT_TTL_EXTEND_TO,
        );
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{
        testutils::{Address as _, Ledger},
        token::{Client as TokenClient, StellarAssetClient},
        Env, String,
    };

    const STROOPS: i128 = 10_000_000;

    fn setup() -> (
        Env,
        LinkdAgentAllowanceClient<'static>,
        Address,
        Address,
        Address,
        Address,
        Address,
    ) {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|l| {
            l.timestamp = 1_700_000_000;
            l.sequence_number = 100;
        });

        let contract_id = env.register(LinkdAgentAllowance, ());
        let client = LinkdAgentAllowanceClient::new(&env, &contract_id);

        let admin = Address::generate(&env);
        let payer = Address::generate(&env);
        let agent = Address::generate(&env);
        let recipient = Address::generate(&env);

        let sac = env.register_stellar_asset_contract_v2(admin.clone());
        let token_addr = sac.address();
        let sac_client = StellarAssetClient::new(&env, &token_addr);
        sac_client.mint(&payer, &(100 * STROOPS));

        let token_client = TokenClient::new(&env, &token_addr);
        token_client.approve(&payer, &contract_id, &(50 * STROOPS), &10_000);

        (env, client, contract_id, payer, agent, recipient, token_addr)
    }

    #[test]
    fn agent_pays_within_cap_directly_from_payer_to_recipient() {
        let (env, client, _cid, payer, agent, recipient, token_addr) = setup();
        let token = TokenClient::new(&env, &token_addr);

        client.grant_allowance(
            &payer,
            &agent,
            &token_addr,
            &(25 * STROOPS),
            &(10 * STROOPS),
            &1_700_003_600,
            &None,
            &true,
        );

        let pid1 = String::from_str(&env, "ld_0000000000000001");
        let rem1 = client.pay_link(&payer, &agent, &token_addr, &recipient, &(8 * STROOPS), &pid1, &true);
        assert_eq!(rem1, 17 * STROOPS);
        assert_eq!(token.balance(&payer), 92 * STROOPS);
        assert_eq!(token.balance(&recipient), 8 * STROOPS);
        assert!(client.is_link_paid(&recipient, &token_addr, &pid1));

        let pid2 = String::from_str(&env, "ld_0000000000000002");
        let rem2 = client.pay_link(&payer, &agent, &token_addr, &recipient, &(10 * STROOPS), &pid2, &true);
        assert_eq!(rem2, 7 * STROOPS);
        assert_eq!(token.balance(&recipient), 18 * STROOPS);
    }

    #[test]
    fn rejects_over_per_tx_cap_and_over_total_cap() {
        let (env, client, _cid, payer, agent, recipient, token_addr) = setup();

        client.grant_allowance(
            &payer,
            &agent,
            &token_addr,
            &(15 * STROOPS),
            &(10 * STROOPS),
            &1_700_003_600,
            &None,
            &true,
        );

        // Over per-tx cap (11 > 10)
        let pid_big = String::from_str(&env, "ld_00000000000000aa");
        let res_per_tx = client.try_pay_link(
            &payer,
            &agent,
            &token_addr,
            &recipient,
            &(11 * STROOPS),
            &pid_big,
            &true,
        );
        assert_eq!(res_per_tx, Err(Ok(Error::ExceedsPerTxCap)));

        // Valid 10 USDC payment
        let pid_ok = String::from_str(&env, "ld_00000000000000bb");
        client.pay_link(&payer, &agent, &token_addr, &recipient, &(10 * STROOPS), &pid_ok, &true);

        // Second 6 USDC payment exceeds remaining 5 USDC total cap
        let pid_over = String::from_str(&env, "ld_00000000000000cc");
        let res_total = client.try_pay_link(
            &payer,
            &agent,
            &token_addr,
            &recipient,
            &(6 * STROOPS),
            &pid_over,
            &true,
        );
        assert_eq!(res_total, Err(Ok(Error::ExceedsTotalCap)));
    }

    #[test]
    fn rejects_expired_revoked_wrong_recipient_and_duplicate_single_use() {
        let (env, client, _cid, payer, agent, recipient, token_addr) = setup();
        let other_recipient = Address::generate(&env);

        client.grant_allowance(
            &payer,
            &agent,
            &token_addr,
            &(20 * STROOPS),
            &(10 * STROOPS),
            &1_700_000_600,
            &Some(recipient.clone()),
            &true,
        );

        // Wrong recipient rejected
        let pid_wrong = String::from_str(&env, "ld_0000000000000010");
        assert_eq!(
            client.try_pay_link(&payer, &agent, &token_addr, &other_recipient, &(5 * STROOPS), &pid_wrong, &true),
            Err(Ok(Error::RecipientNotAllowed))
        );

        // Valid payment then duplicate single-use rejected
        let pid_dup = String::from_str(&env, "ld_0000000000000011");
        client.pay_link(&payer, &agent, &token_addr, &recipient, &(5 * STROOPS), &pid_dup, &true);
        assert_eq!(
            client.try_pay_link(&payer, &agent, &token_addr, &recipient, &(5 * STROOPS), &pid_dup, &true),
            Err(Ok(Error::DuplicateLinkPayment))
        );

        // Advance past expiry -> rejected
        env.ledger().with_mut(|l| l.timestamp = 1_700_000_601);
        let pid_exp = String::from_str(&env, "ld_0000000000000012");
        assert_eq!(
            client.try_pay_link(&payer, &agent, &token_addr, &recipient, &(5 * STROOPS), &pid_exp, &true),
            Err(Ok(Error::AllowanceExpired))
        );

        // Re-grant with no expiry, then revoke -> rejected
        client.grant_allowance(&payer, &agent, &token_addr, &(20 * STROOPS), &(10 * STROOPS), &0, &None, &true);
        client.revoke_allowance(&payer, &agent, &token_addr);
        let pid_rev = String::from_str(&env, "ld_0000000000000013");
        assert_eq!(
            client.try_pay_link(&payer, &agent, &token_addr, &recipient, &(5 * STROOPS), &pid_rev, &true),
            Err(Ok(Error::AllowanceRevoked))
        );
    }

    #[test]
    fn dummy_token_cannot_poison_another_merchants_payment_id() {
        let (env, client, cid, payer, agent, recipient, token_addr) = setup();

        let attacker = Address::generate(&env);
        let attacker_agent = Address::generate(&env);
        let dummy_admin = Address::generate(&env);
        let dummy_sac = env.register_stellar_asset_contract_v2(dummy_admin);
        let dummy_token = dummy_sac.address();
        StellarAssetClient::new(&env, &dummy_token).mint(&attacker, &1_000);
        TokenClient::new(&env, &dummy_token).approve(&attacker, &cid, &1_000, &10_000);

        let shared_pid = String::from_str(&env, "ld_1111222233334444");

        // Attacker settles the same payment_id on a dummy token first.
        client.grant_allowance(
            &attacker,
            &attacker_agent,
            &dummy_token,
            &100,
            &100,
            &0,
            &None,
            &true,
        );
        client.pay_link(&attacker, &attacker_agent, &dummy_token, &recipient, &1, &shared_pid, &true);

        // Legitimate merchant payment on the real token still succeeds.
        client.grant_allowance(
            &payer,
            &agent,
            &token_addr,
            &(20 * STROOPS),
            &(10 * STROOPS),
            &0,
            &None,
            &true,
        );
        assert!(!client.is_link_paid(&recipient, &token_addr, &shared_pid));
        client.pay_link(&payer, &agent, &token_addr, &recipient, &(5 * STROOPS), &shared_pid, &true);
        assert!(client.is_link_paid(&recipient, &token_addr, &shared_pid));
    }

    #[test]
    fn rogue_agent_cannot_bypass_payer_enforced_single_use_policy() {
        let (env, client, _cid, payer, agent, recipient, token_addr) = setup();

        client.grant_allowance(
            &payer,
            &agent,
            &token_addr,
            &(25 * STROOPS),
            &(10 * STROOPS),
            &0,
            &None,
            &true,
        );

        let pid = String::from_str(&env, "ld_aaaa1111bbbb2222");
        // Agent attempts to pass single_use = false on both calls.
        client.pay_link(&payer, &agent, &token_addr, &recipient, &(5 * STROOPS), &pid, &false);
        let replay = client.try_pay_link(
            &payer,
            &agent,
            &token_addr,
            &recipient,
            &(5 * STROOPS),
            &pid,
            &false,
        );
        assert_eq!(replay, Err(Ok(Error::DuplicateLinkPayment)));
    }

    #[test]
    fn direct_payer_settles_link_and_enforces_single_use() {
        let (env, client, _cid, payer, _agent, recipient, token_addr) = setup();
        let token = TokenClient::new(&env, &token_addr);

        let pid = String::from_str(&env, "ld_dddd1111eeee2222");
        client.pay_direct(&payer, &token_addr, &recipient, &(12 * STROOPS), &pid, &true);
        assert_eq!(token.balance(&payer), 88 * STROOPS);
        assert_eq!(token.balance(&recipient), 12 * STROOPS);
        assert!(client.is_link_paid(&recipient, &token_addr, &pid));

        let dup = client.try_pay_direct(
            &payer,
            &token_addr,
            &recipient,
            &(12 * STROOPS),
            &pid,
            &true,
        );
        assert_eq!(dup, Err(Ok(Error::DuplicateLinkPayment)));
    }

    #[test]
    fn attacker_tiny_single_use_payment_cannot_block_real_payer() {
        let (env, client, cid, payer, agent, recipient, token_addr) = setup();
        let attacker = Address::generate(&env);
        let payer2 = Address::generate(&env);
        let token = TokenClient::new(&env, &token_addr);
        // Re-registering admin isn't stored in setup(); transfer dust from payer to fund test actors.
        token.transfer(&payer, &attacker, &100);
        token.transfer(&payer, &payer2, &(10 * STROOPS));

        let pid = String::from_str(&env, "ld_5555666677778888");

        // Attacker attempts to grief the single-use paymentId with a 1-stroop payment.
        client.pay_direct(&attacker, &token_addr, &recipient, &1, &pid, &true);
        assert!(client.has_payer_paid(&attacker, &recipient, &token_addr, &pid));
        assert!(!client.has_payer_paid(&payer, &recipient, &token_addr, &pid));

        // Legitimate payer + delegated agent must still succeed with single_use = true.
        client.grant_allowance(
            &payer,
            &agent,
            &token_addr,
            &(25 * STROOPS),
            &(15 * STROOPS),
            &0,
            &None,
            &true,
        );
        token.approve(&payer, &cid, &(25 * STROOPS), &10_000);
        client.pay_link(&payer, &agent, &token_addr, &recipient, &(10 * STROOPS), &pid, &true);
        assert!(client.has_payer_paid(&payer, &recipient, &token_addr, &pid));

        // Another legitimate payer calling pay_direct with single_use = true also succeeds.
        client.pay_direct(&payer2, &token_addr, &recipient, &(5 * STROOPS), &pid, &true);
        assert!(client.has_payer_paid(&payer2, &recipient, &token_addr, &pid));

        // Same payer trying to replay single_use is still rejected.
        assert_eq!(
            client.try_pay_direct(&attacker, &token_addr, &recipient, &1, &pid, &true),
            Err(Ok(Error::DuplicateLinkPayment))
        );
        assert_eq!(
            client.try_pay_link(&payer, &agent, &token_addr, &recipient, &(1 * STROOPS), &pid, &true),
            Err(Ok(Error::DuplicateLinkPayment))
        );
    }

    #[test]
    fn get_link_total_accumulates_verified_token_payments_durably() {
        let (env, client, _cid, payer, agent, recipient, token_addr) = setup();
        let dummy_admin = Address::generate(&env);
        let dummy_sac = env.register_stellar_asset_contract_v2(dummy_admin);
        let dummy_token = dummy_sac.address();
        StellarAssetClient::new(&env, &dummy_token).mint(&payer, &(100 * STROOPS));

        let pid = String::from_str(&env, "ld_9999aaaabbbbcccc");

        // Pay 50 units in a worthless dummy token first.
        client.pay_direct(&payer, &dummy_token, &recipient, &(50 * STROOPS), &pid, &false);

        // Real token total must remain zero.
        let before = client.get_link_total(&recipient, &token_addr, &pid);
        assert_eq!(before.total_paid, 0);
        assert_eq!(before.payment_count, 0);
        assert!(!client.is_link_paid(&recipient, &token_addr, &pid));

        // Two real payments (8 via agent pay_link, 12 via pay_direct) accumulate cleanly.
        client.grant_allowance(
            &payer,
            &agent,
            &token_addr,
            &(25 * STROOPS),
            &(10 * STROOPS),
            &0,
            &None,
            &false,
        );
        client.pay_link(&payer, &agent, &token_addr, &recipient, &(8 * STROOPS), &pid, &false);
        env.ledger().with_mut(|l| l.timestamp = 1_700_000_050);
        client.pay_direct(&payer, &token_addr, &recipient, &(12 * STROOPS), &pid, &false);

        let after = client.get_link_total(&recipient, &token_addr, &pid);
        assert_eq!(after.total_paid, 20 * STROOPS);
        assert_eq!(after.payment_count, 2);
        assert_eq!(after.last_paid_at, 1_700_000_050);
        assert!(client.is_link_paid(&recipient, &token_addr, &pid));

        // Dummy token accounting stays strictly isolated.
        let dummy_after = client.get_link_total(&recipient, &dummy_token, &pid);
        assert_eq!(dummy_after.total_paid, 50 * STROOPS);
        assert_eq!(dummy_after.payment_count, 1);
    }
}
