# Axill

An air-gapped agentic accounts payable layer on Stellar: reads invoices locally, verifies them against an internal vendor ledger, and stages USDC payments gated by on-chain Soroban policies and offline ML-DSA post-quantum sign-off.

In everyday words: drop in a bill. An AI on your own computer reads it, plain code checks it against your supplier list, and a USDC payment is lined up on Stellar. **The money moves only after a person approves it on a phone that is kept offline.**

Runs on the Stellar test network with Circle's test USDC. Real USDC on mainnet is [opt-in](#real-money).

**Phone app, live:** https://axill-phone-weld.vercel.app (choose **Use a practice key** to look around)

## Proof on the test network

- Vault contract: [`CDX4GVO3AOG4K4E4WTES7Q7VQKFF3SDWUMTVCKUY6EA73BYNZNPPDX5T`](https://stellar.expert/explorer/testnet/contract/CDX4GVO3AOG4K4E4WTES7Q7VQKFF3SDWUMTVCKUY6EA73BYNZNPPDX5T)
- A bill it paid, after an ML-DSA approval: [`2016b6b086295fa0c75c679b0d8279053f71083f08e72f555f7351e080caebfa`](https://stellar.expert/explorer/testnet/tx/2016b6b086295fa0c75c679b0d8279053f71083f08e72f555f7351e080caebfa)

## How it fits together

```
 bill ──► desk (your computer, online) ──► vault (Soroban contract) ──► supplier
              │        ▲                        ▲
      request │ QR     │ QR approval            │ rebuilds the request from its own
              ▼        │ (ML-DSA signature)     │ records, then checks the signature
            phone (offline, holds the key) ─────┘
```

| Part | Where | What it can do |
| --- | --- | --- |
| Vault | `contracts/vault` | Holds the USDC, the supplier list and the limits. Pays only when every rule and the phone's signature agree. |
| Desk | `server`, `desk` | Reads bills with a local model, checks them, lines up payments. Cannot move money. |
| Phone | `phone` | Makes and keeps the ML-DSA-44 key. Shows what is being approved, and signs it. |

**The phone shows what the vault will do.** The vault never takes the signed text from the computer. It rebuilds it from its own supplier list and the lined-up payment (`contracts/vault/src/message.rs`). If a hacked computer showed the phone a different name or amount, the signature would not fit.

**The AI works like a clerk, not a signatory.** The agent (`server/model.ts`) takes a bill step by step: it records the details, looks up the supplier, looks for an earlier payment, then asks to prepare the payment or stops. If its reading is rejected it can read the bill again. It is a small model running inside the app.

**It can hold a bill back, but never wave one through.** `server/checks.ts`, which has no AI in it, runs every check again before anything is lined up. Payment addresses are found by code using Stellar's built-in checksum, and money only ever goes to the address in the vault's list.

**Two copies of the vendor ledger must agree.** This computer keeps its own record of the suppliers the phone approved (`server/ledger.ts`), and the vault keeps one on Stellar. A supplier that is in only one of them is not paid.

**The vault has its own policies,** enforced on Stellar whatever the computer says: approved suppliers only, a limit per payment and per day, each invoice number once, one supplier per address, and approvals that expire after 7 days.

**The signature check is native.** Stellar's Protocol 30 added ML-DSA verification to contracts (CAP-87), and the vault calls it directly.

## Run it

You need Node 22.18 or newer, about 2 GB of disk space, and a computer with a camera.

```sh
npm install
npm run setup     # downloads the AI model (1.3 GB, once) and builds the screens
npm start         # the desk:  http://localhost:4410
npm run phone     # the phone app, for trying it on the same computer: http://localhost:4411
```

To try it on one computer, open the phone app in a second window and choose **Use a practice key**. Where a camera is asked for, use **Copy as text instead** on one side and **No camera?** on the other.

Then:

1. Show the phone's code to the desk and create the vault.
2. On the Vault tab, add test USDC.
3. Run `npm run samples`. It makes two practice suppliers and five bills in `samples/`.
4. Add the suppliers from `samples/suppliers.txt`, approving each on the phone.
5. Drop in the bills. The first can be paid. The other four are stopped, each for a different reason.

### On a real phone

The phone app is live at **https://axill-phone-weld.vercel.app**. Open it on a spare phone, add it to the home screen, switch on airplane mode, then create the key. The app will not create or use a real key while the phone is online, and its page is forbidden from opening connections.

To host your own copy, run `npm run build` and put the folder `dist/phone` on any static `https://` host.

### The website

The public site is in `site`: a landing page, Security and Get started. `npm run site` opens it at http://localhost:4412 while you edit. `npm run build:site` writes it to `dist/site`, which any static host can serve. The approval demo on the landing page signs with the same code as the phone.

## Real money

Axill uses the test network unless you set both of these:

```sh
AXILL_NETWORK=mainnet AXILL_ACCEPT_UNAUDITED=yes npm start
```

**The vault has not been audited. A mistake in it could lose the money for good.** Use amounts you can afford to lose.

- Setting up costs about 24 XLM in network fees. The desk shows the address to send XLM to, and asks for 40 to leave some for later payments.
- Until there is an audit, the apps stop at 100 USDC for one payment and a daily limit of 500.
- Use a new key, made on the phone in airplane mode. A practice key can't approve real money, and a key already used on the test network stays with its test vault.
- The phone needs a copy of the app that knows about mainnet. One installed earlier will refuse the request.
- **Back up `data/mainnet` somewhere private.** Only that computer's key can line up payments. If it is lost, the USDC can't be moved, even with the phone.
- Fund the vault from a wallet that can pay contract addresses. Send a small amount first.
- Suppliers must use their own wallet, not an exchange's deposit address, because payments carry no memo.

The desk uses a public Stellar server. To use your own, set `AXILL_RPC` to its `https://` address.

## Tests

```sh
npm test                # checks, message format, QR codes, signatures
npm run test:contract   # the vault's source (needs Rust)
npm run test:wasm       # the same tests on the compiled vault that ships
npm run test:attack     # tries to rob a live vault on the test network
npm run samples && npm run test:e2e   # everything, on the test network, in Chrome
```

The contract in `contracts/wasm/vault.wasm` is already built. To rebuild it, install [stellar-cli](https://developers.stellar.org/docs/tools/cli) 30 or newer and run `npm run build:contract`.

## Limits to know about

- **Not audited.** It uses the test network unless you [choose otherwise](#real-money). The [audit pack](docs/audit.md) lists the known weaknesses.
- **The computer's key matters too.** Only it can line up payments, and it can't be replaced. Back up the `data` folder.
- **It cannot stop someone approving a bad payment without looking.**
- **The 24 words matter.** The vault obeys one key for good. If the phone and the paper are both lost, the money cannot be moved.
- **Payments are public.** Supplier names, invoice numbers and amounts are visible on Stellar.
- **ML-DSA protects the approval.** The Stellar transaction that carries it is still signed the ordinary way.
- **Offline detection is a guide.** A browser can tell that a phone is connected, but cannot switch its radios off.
