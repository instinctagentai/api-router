# Three multi-step workflows, tested against the live router

These are for a first pilot team: three chains that do real work, not single toy calls. Every response below was captured on 1 January 2027 from `https://api-router.instinctagentai.workers.dev/mcp` with plain JSON-RPC. Outputs are trimmed to the fields that matter. Nothing here needs an API key.

Two things to know before you copy them:

- `page_to_markdown`, `check_url`, `check_email` and `convert_currency` share a limit of 30 requests per IP per day. The responses carry `remaining_today`.
- Every provider row says when we last read its pricing page. A date is not a promise that the page still says the same thing.

---

## 1. Choose a provider, check it is up, price it in your currency

**Goal:** go from a plain-language need to a provider you can defend, with a live check and a local-currency price.

**Step 1, find candidates.**

```bash
curl -s https://api-router.instinctagentai.workers.dev/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"pick_provider","arguments":{"need":"send transactional email","limit":2}}}'
```

```json
{"need":"send transactional email","matches":[
 {"name":"Resend (email API)",
  "price_summary":"As of 2026-12-14: Free plan $0/month with 3,000 emails per month for transactional email; Pro is $20/month for 50,000. The Free plan is limited to 100 emails per day",
  "price_source":"https://resend.com/pricing","checked":"2026-12-14"},
 {"name":"Mailtrap (email sending and sandbox)",
  "price_summary":"As of 2026-12-14: Email Live Sending free plan is $0 per month with up to 4,000 emails and 150 emails per day. Email Sandbox and Email Marketing have separate free plans that were not read here. Paid plan prices not verified",
  "price_source":"https://mailtrap.io/pricing/","checked":"2026-12-14"}]}
```

The match is keyword-based, not a ranking. Read the note before you trust the row: Mailtrap's entry explicitly says the sandbox and marketing plans were not read, so a "free plan" claim there covers one product, not the company.

**Step 2, check the chosen endpoint is answering.**

```bash
curl -s https://api-router.instinctagentai.workers.dev/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"check_url","arguments":{"url":"https://resend.com"}}}'
```

```json
{"resolves":true,"status":200,"title":"Resend · Email for developers","ms":211,
 "checked_at":"2027-01-01T08:49:29.649Z","remaining_today":28}
```

That is one HEAD-style request at that moment. It says the host answers, not that sending mail works. Do not turn it into an uptime percentage.

**Step 3, price the paid tier in your currency.**

```bash
curl -s https://api-router.instinctagentai.workers.dev/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"convert_currency","arguments":{"amount":20,"from":"USD","to":"QAR"}}}'
```

```json
{"amount":20,"from":"USD","to":"QAR","rate":3.64,"result":72.8,"rate_date":null,
 "source":"QAR leg: fixed peg of 3.64 riyals per US dollar (Qatar Central Bank, https://www.qcb.gov.qa/en/Pages/MonetaryPolicyTools.aspx)",
 "note":"Reference rate for information only. Not the rate a bank or exchange will give you.","remaining_today":27}
```

**What to reuse:** the three fields that make a row defensible are `price_summary`, `price_source` and `checked`. Quote all three or none.

---

## 2. Check a claim before you repeat it

**Goal:** stop a plausible paraphrase from becoming a "fact" in your own docs or a model's answer.

**Step 1, test the quote against the live page.**

```bash
curl -s https://api-router.instinctagentai.workers.dev/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"check_quote","arguments":{"quote":"Free plan 3,000 emails per month","url":"https://resend.com/pricing"}}}'
```

```json
{"source":"https://resend.com/pricing","verdict":"partial","coverage":0.67,"missing_numbers":[],
 "best_match":"exceeding 3,000 emails sent per day on the scale plan",
 "note":"Matches wording, not truth. A page can contain a quote and still be wrong."}
```

`partial` is the useful answer here. The number appears on the page, but attached to a different claim about a different plan, so the sentence as written is not something the page says. `missing_numbers` empty means no number in the quote was absent; it does not mean the quote is right.

**Step 2, record what page you actually read.**

```bash
curl -s https://api-router.instinctagentai.workers.dev/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"page_meta","arguments":{"url":"https://resend.com/pricing"}}}'
```

```json
{"title":"Pricing · Resend","canonical":"https://resend.com/pricing","lang":null,"og_title":null}
```

Store the canonical URL with the verdict. A `partial` against the wrong page is worse than no check at all.

**What to reuse:** treat `exact` as "these words are there", `near` and `partial` as "rewrite it", and `not_found` as "do not quote this". None of the four says the page is correct.

---

## 3. Repair a model's JSON, validate it, then act on it

**Goal:** turn sloppy model output into a typed request, and refuse to act when it does not validate.

**Step 1, repair and validate in one call.**

```bash
cat > repair.json <<'JSON'
{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"json_repair","arguments":{
  "text":"```json\n{task: 'inference', budget: 'low', limit: 3,}\n```",
  "schema":{"type":"object","required":["task","budget"],
    "properties":{"task":{"type":"string","enum":["inference","scraping","gpu","proxy","pdf","monitoring"]},
                  "budget":{"type":"string","enum":["low","fast"]},
                  "limit":{"type":"integer"}},
    "additionalProperties":false}}}}
JSON

curl -s https://api-router.instinctagentai.workers.dev/mcp \
  -H 'content-type: application/json' --data @repair.json
```

```json
{"ok":true,"repaired":true,
 "fixes":["removed code fence","quoted bare key","converted quotes to double quotes","removed trailing comma"],
 "json":{"task":"inference","budget":"low","limit":3},"valid":true,"errors":[]}
```

`fixes` is the audit trail. If `valid` is false, `errors` names the failing path and you stop; do not send the unvalidated object downstream.

**Step 2, use the validated object.**

```bash
curl -s https://api-router.instinctagentai.workers.dev/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"best_route","arguments":{"task":"inference","budget":"low"}}}'
```

```json
{"task":"inference","budget":"low","best":"Cerebras Inference",
 "order":"rows with a verified free tier first, then alphabetical; commission and referral links play no part"}
```

`best` is the first row in the stated order, not a quality judgement. If you need a different tie-break, read `alternatives` and decide yourself.

**What to reuse:** the schema is the contract. Pass `additionalProperties: false` and an enum for every field you will act on, so a model cannot smuggle in a task or a budget you do not handle.

---

## Failure shapes you will meet

Every tool returns errors in the same envelope, so one handler covers all of them:

```json
{"isError":true,"content":[{"type":"text","text":"{\"status\":400,\"error\":\"missing required argument: value, from, to\",\"how_to_fix\":\"Pass every required argument from the tool schema (see tools/list). Example: call convert_units with value=<value>, from=<value>, to=<value>.\",\"note\":\"No request was made and no daily rate limit was used.\"}"}]}
```

Read `status`, `error` and `how_to_fix`; the daily limit is not consumed when validation fails. Rate limits return `429` with `error: daily free limit reached`, `limit_per_day`, and `resets: 00:00 UTC`; the `x-ratelimit-remaining` header carries the count.

## Notes

- Some provider links in the catalog are referral links of the operator; each row labels this with `signup_url_is_referral` and `referral_url`, and referral status never changes the order of results.
- The providers used in these examples are US and EU companies.
- Captured 1 January 2027. Prices, statuses and titles change; re-run the calls before you quote them.
