import type { ReactNode } from "react";
import Link from "next/link";

/** Shay's checkout shell. PayLink inside carries the real payment flows. */
export default function Checkout({ children }: { children: ReactNode }) {
  return (
    <div id="pay2" className="co">
      <div className="cow">
        <div className="cot">
          <Link className="logo" id="ph" href="/">
            linkd
          </Link>
          <span>Stellar testnet, no real funds</span>
        </div>
        {children}
      </div>
    </div>
  );
}
