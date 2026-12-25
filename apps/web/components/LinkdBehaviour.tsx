"use client";
import { useEffect } from "react";
import { applyTheme, loadTheme, saveTheme } from "@/lib/theme";

/**
 * Landing interactions from Shay's frontend: dropdowns, theme toggle,
 * demo tabs, agent terminal, stacked sections and copy buttons.
 * Marketing demos only. Real sign in, links and payments live on
 * /login, /app and /pay/[id] and talk to Privy, Stellar and the API.
 */
export default function LinkdBehaviour() {
  useEffect(() => {
    const qs = (s: string): any => document.querySelector(s);
    const $ = (s: string): any[] => [...document.querySelectorAll(s)];
    const root = document.documentElement;
    const cleanups: Array<() => void> = [];
    const on = (el: any, ev: string, fn: any, opts?: any) => {
      if (!el) return;
      el.addEventListener(ev, fn, opts);
      cleanups.push(() => el.removeEventListener(ev, fn, opts));
    };

    const close = () =>
      $(".dd").forEach((d) => {
        d.classList.remove("open");
        d.firstElementChild?.setAttribute("aria-expanded", "false");
      });
    $(".dd button").forEach((b) =>
      on(b, "click", (e: Event) => {
        e.stopPropagation();
        const open = !b.parentNode.classList.contains("open");
        close();
        b.parentNode.classList.toggle("open", open);
        b.setAttribute("aria-expanded", String(open));
      })
    );
    on(document, "click", close);
    on(document, "keydown", (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    });

    on(document.getElementById("theme"), "click", () => {
      const dark =
        root.dataset.theme === "dark" ||
        (!root.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches);
      saveTheme(dark ? "light" : "dark");
    });
    applyTheme(loadTheme());

    let toastTimer: ReturnType<typeof setTimeout>;
    const say = (m: string) => {
      const x = document.getElementById("toast");
      if (!x) return;
      x.textContent = m;
      x.dataset.k = /blocked/.test(m) ? "warn" : "ok";
      x.className = "on";
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => (x.className = ""), 1800);
    };
    $("[data-copy]").forEach((b) =>
      on(b, "click", () =>
        navigator.clipboard
          .writeText(b.dataset.copy)
          .then(() => say("Copied"), () => say("Copy was blocked, select the text instead"))
      )
    );

    const tabs = (id: string, fn: (i: number) => void) => {
      const list = $("#" + id + " button");
      list.forEach((b) =>
        on(b, "click", () => {
          list.forEach((o) => o.setAttribute("aria-pressed", String(o === b)));
          fn(list.indexOf(b));
        })
      );
      if (list.length) fn(0);
    };
    const payTabs: Array<[string, string[]]> = [
      ["Pay with email", ["Enter your email", "Type the 6-digit code", "Approve the USDC payment"]],
      [
        "Pay with a browser wallet",
        [
          "Connect Freighter, xBull, Albedo, LOBSTR or another wallet",
          "Add test funds or a USDC trustline if needed",
          "Sign the payment",
        ],
      ],
      [
        "Pay by QR or by hand",
        [
          "Scan the QR with a Stellar wallet",
          "Or copy the recipient, amount and memo",
          "Keep the memo so the payment is matched",
        ],
      ],
    ];
    tabs("pay", (i) => {
      const out = document.getElementById("payout");
      if (out)
        out.innerHTML =
          "<h3>" + payTabs[i][0] + "</h3><ol>" + payTabs[i][1].map((x) => "<li>" + x + "</li>").join("") + "</ol>";
    });
    const statusTabs: Array<[number, string]> = [
      [0, "Nothing has arrived yet."],
      [50, "Some of the amount has arrived. The rest can still be paid."],
      [100, "The full amount has settled on Stellar."],
      [0, "The deadline passed, so the link is closed."],
    ];
    tabs("st", (i) => {
      const fill = document.getElementById("fill");
      const out = document.getElementById("stout");
      if (fill) fill.style.width = statusTabs[i][0] + "%";
      if (out) out.textContent = statusTabs[i][1];
    });
    const accountTabs: Array<[string, string, string[]]> = [
      ["Overview", "Your balance and what just happened.", ["USDC balance with copy, QR and Stellar Expert link", "Add test funds", "Recent activity snapshot"]],
      ["Links", "Create and follow every payment link.", ["New link with expiry and single use", "Filter by All, Paid, Partial, Unpaid or Expired", "Copy, share and re-verify on chain"]],
      ["Activity", "Money in and money out.", ["Incoming and outgoing transfers", "Memo tags and timestamps", "Stellar Expert receipt links"]],
      ["Profile", "How you appear to people who pay you.", ["Avatar and color", "Display name, username and bio", "Email and receiving address"]],
      ["Settings", "Set things up your way.", ["Light, dark or system appearance", "Link defaults, passkeys and 2FA", "Export or clear local data, sign out"]],
    ];
    tabs("acc", (i) => {
      const out = document.getElementById("accout");
      if (out)
        out.innerHTML =
          "<h3>" + accountTabs[i][0] + "</h3><p>" + accountTabs[i][1] + "</p><ul>" +
          accountTabs[i][2].map((x) => "<li>" + x + "</li>").join("") + "</ul>";
    });

    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const hero = qs(".hero");
    let raf = 0;
    if (!still && hero) {
      const canvas = hero.querySelector("canvas");
      const ctx = canvas?.getContext("2d");
      if (canvas && ctx) {
        let petals: any[] = [];
        const size = () => {
          canvas.width = hero.clientWidth;
          canvas.height = hero.clientHeight;
        };
        size();
        on(window, "resize", size);
        const petal = (x: number, y: number) => ({
          x, y, vx: Math.random() - 0.3, vy: 0.4 + Math.random() * 0.7,
          a: Math.random() * 6, r: 4 + Math.random() * 4,
        });
        for (let i = 0; i < 18; i++) petals.push(petal(Math.random() * canvas.width, Math.random() * canvas.height));
        on(hero, "pointermove", (e: PointerEvent) => {
          const k = e.clientX / hero.clientWidth - 0.5;
          $("[data-d]").forEach((el) => {
            el.style.translate = el.classList.contains("big")
              ? `calc(-50% + ${k * el.dataset.d}px) -50%`
              : `${k * el.dataset.d}px 0`;
          });
        });
        on(hero, "pointerdown", (e: PointerEvent) => {
          if ((e.target as HTMLElement).closest("a,button")) return;
          const r = hero.getBoundingClientRect();
          for (let i = 0; i < 14; i++)
            petals.push(petal(e.clientX - r.left + Math.random() * 50 - 25, e.clientY - r.top + Math.random() * 30 - 15));
          petals = petals.slice(-90);
        });
        const frame = () => {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          for (const p of petals) {
            p.x += p.vx + Math.sin(p.a) * 0.5;
            p.y += p.vy;
            p.a += 0.02;
            if (p.y > canvas.height) { p.y = -10; p.x = Math.random() * canvas.width; }
            ctx.fillStyle = "#ffa9a8d9";
            ctx.beginPath();
            ctx.ellipse(p.x, p.y, p.r, p.r * 0.55, p.a, 0, 7);
            ctx.fill();
          }
          raf = requestAnimationFrame(frame);
        };
        frame();
      }
    }

    const term = document.getElementById("term");
    const cmd = "curl -i https://trylinkd.vercel.app/pay/ld_your_link";
    const lines: Array<[string, string]> = [
      ["hot", "HTTP/1.1 402 Payment Required"],
      ["dim", "# agent reads the payment terms"],
      ["", "recipient, amount, memo"],
      ["dim", "# agent signs within its allowance"],
      ["ok", "payment sent, verifying on Stellar..."],
      ["ok", "settled"],
    ];
    let run = 0;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, still ? 0 : ms));
    const type = async () => {
      if (!term) return;
      const id = ++run;
      term.innerHTML = '<span class="ok">$</span> <span></span><i class="cur"></i>';
      const target = term.children[1];
      for (const ch of cmd) {
        await wait(38);
        if (id !== run) return;
        target.textContent += ch;
      }
      await wait(600);
      for (const [cls, text] of lines) {
        if (id !== run) return;
        term.querySelector(".cur")?.insertAdjacentHTML("beforebegin", '\n<span class="' + cls + '">' + text + "</span>");
        await wait(650);
      }
    };
    on(document.getElementById("replay"), "click", type);
    let observer: IntersectionObserver | undefined;
    if (term) {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries[0].isIntersecting) {
            void type();
            observer?.disconnect();
          }
        },
        { threshold: 0.5 }
      );
      observer.observe(term);
    }

    const cards = $("#links,#checkout,#status,#agents,#account,#security,#how,#faq");
    const outro = qs(".outro");
    cards.forEach((c) => c.classList.add("stack"));
    const fit = () => {
      if (hero) hero.style.top = Math.min(0, innerHeight - hero.offsetHeight) + "px";
      cards.forEach((c) => (c.style.top = Math.min(0, innerHeight - c.offsetHeight) + "px"));
    };
    const deck = () => {
      if (!cards.length) return;
      const q = still ? 0 : Math.max(0, Math.min(1, 1 - cards[0].getBoundingClientRect().top / innerHeight));
      if (hero) {
        hero.style.scale = String(1 - q * 0.06);
        hero.style.filter = q ? "brightness(" + (1 - q * 0.25) + ")" : "";
      }
      cards.forEach((c, i) => {
        const next = cards[i + 1] || outro;
        if (!next || still) return;
        const p = Math.max(0, Math.min(1, 1 - next.getBoundingClientRect().top / innerHeight));
        c.style.scale = String(1 - p * 0.06);
        c.style.filter = p ? "brightness(" + (1 - p * 0.25) + ")" : "";
      });
    };
    on(window, "scroll", deck, { passive: true });
    on(window, "resize", fit);
    const resizeObserver = new ResizeObserver(fit);
    resizeObserver.observe(document.body);
    fit();
    deck();
    $('a[href^="#"]').forEach((a) =>
      on(a, "click", (e: Event) => {
        const el = document.getElementById(a.getAttribute("href").slice(1));
        if (!el) return;
        e.preventDefault();
        const card = el.closest(".stack") || el;
        cards.forEach((c) => { c.style.position = "relative"; c.style.top = "0"; c.style.scale = "1"; });
        const y = card.getBoundingClientRect().top + scrollY;
        cards.forEach((c) => (c.style.position = ""));
        fit();
        scrollTo({ top: y, behavior: still ? "auto" : "smooth" });
      })
    );

    return () => {
      run++;
      cancelAnimationFrame(raf);
      observer?.disconnect();
      resizeObserver.disconnect();
      cleanups.forEach((fn) => fn());
    };
  }, []);
  return null;
}
