# Audit pack

What an auditor needs to know before reading the code, and what we already know is weak. **No independent audit has been done.**

## Scope

| | Files | Why |
| --- | --- | --- |
| First | `contracts/vault/src/lib.rs`, `message.rs`, `types.rs` (about 650 lines) | Holds the money and makes every final decision |
| First | `shared/message.ts`, `shared/key.ts`, `shared/networks.ts` | The bytes the phone shows and signs. They must match `message.rs` exactly |
| Second | `phone/` | Makes, stores and uses the only key that can approve |
| Second | `server/approvals.ts`, `server/chain.ts`, `server/checks.ts` | The online side. Not trusted with money, but it can mislead or obstruct |
| Out | `site/`, `scripts/`, the AI model's accuracy | Cannot affect what the vault accepts |

`contracts/wasm/vault.wasm` is what gets deployed. SHA-256: `cd5adcaf2690cfd7ce481c121d33e9f3f284c7876fa0787bcf69c945a275978f`.

## Who is trusted with what

| Party | Can | Must never be able to |
| --- | --- | --- |
| Operator (key on the online computer) | Line up and cancel payments | Move USDC, change suppliers or limits |
| Approver (ML-DSA-44 key on the offline phone) | Approve one exact payment, supplier change or limit change | Pay above the limits, or to an address not on the list |
| Anyone else | Deliver a signature the approver made | Anything else |
| Circle | Freeze any USDC balance, including the vault's | |

Assume the online computer is fully controlled by an attacker.

## What must always hold

1. USDC leaves the vault only through `pay`, to the address stored for an active supplier.
2. `pay` succeeds only with the approver's signature over the network, vault, payment number, expiry, supplier number, name, address, amount and invoice held in storage.
3. A payment is paid at most once. An invoice number is paid at most once for each supplier, after removing everything but letters and digits and ignoring case.
4. No payment exceeds `per_payment`, and no UTC day exceeds `per_day`, using the limits in force when it is paid.
5. Supplier and limit changes need the approver's signature over the current nonce. Each is usable once. A failed call leaves the nonce alone.
6. An address belongs to one supplier number for good.
7. A signature made for one vault, network or kind of action is useless for any other.
8. The phone displays every field it signs, and refuses bytes it can't fully decode.

## Known weaknesses

1. **The operator can't be replaced.** Only the operator can call `stage`, and the approver has no way to appoint a new one. If the computer's key is lost, the USDC is stuck even though the phone still works. If the key is stolen, the thief can cancel every payment before it is approved, with the same result. The app asks for a backup, which covers loss but not theft. *Suggested fix: a `set_operator` call signed by the approver.*
2. **The approver can't be replaced.** If the phone and its 24 words are both lost, the USDC is stuck. If they are stolen, there is no way to revoke them.
3. **The vault can't be upgraded or paused.** This removes a way to attack it, but a flaw can only be escaped by paying the balance out to an approved address.
4. **The phone learns the vault's address from the computer.** A hacked computer could show the address of a different contract and invite a deposit to it. Check the contract independently before sending a large amount.
5. **The first limits are not signed by the phone.** The computer sets them when it creates the vault.
6. **The daily limit resets at midnight UTC,** so up to twice the limit can be paid within a few minutes either side of it.
7. **Payments carry no memo.** Paying an exchange's shared deposit address could lose the money.
8. **The cap on real money is in the apps, not the contract.** The phone refuses to sign above 100 USDC a payment. The daily figure of 500 is checked when limits are set, not on each payment.
9. **The phone app is a web page.** Whoever controls its hosting controls the code a new phone installs. It keeps its own copy after that.

## What has been checked so far

- 27 contract tests, run against both the source and the compiled `vault.wasm`. One makes 1,500 random calls and checks rules 1, 2, 3 and 4 after each step.
- `npm run test:attack`: 17 attacks on a live test vault.
- `npm run test:e2e`: the whole product on the test network.
- `cargo audit`: two advisories, in `crypto-bigint` and `curve25519-dalek`. Both come in only through the test tools. Neither is in the contract's own build.

Still to do: reproduce `vault.wasm` byte for byte with `stellar contract build`, run a static analyser (Scout 0.3.19 would not install with the current Rust toolchain), and prove the rules above formally.

## Running it

```sh
npm ci
npm test                # message format, signatures, checks, networks
npm run test:contract   # the source
npm run test:wasm       # the compiled file
npm run test:attack     # a live vault on the test network
cargo audit             # known problems in Rust dependencies
cargo scout-audit       # static analysis (cargo install cargo-scout-audit)
```

## Questions for the auditor

- Can any sequence of calls break a rule above, in particular through archived and restored storage entries?
- Is `normalise` strict enough? It drops characters that aren't ASCII letters or digits, so `A-É1` and `A1` are treated as the same invoice.
- Can `message.rs` and `shared/message.ts` ever disagree about the same bytes?
- Is `ml_dsa_44_verify` used correctly, including the context string?
- Is the design for replacing the operator, once written, safe against a stolen operator key?
