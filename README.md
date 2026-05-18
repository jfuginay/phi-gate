# phi-gate

> **PHI never leaves your perimeter.** A self-hostable LLM gateway that enforces local-only routing for protected health information — with a hard stop when your local backend is unavailable.

---

## The threat model

Healthcare workers are pasting patient data into ChatGPT, Gemini, and browser-extension copilots every day. They're not trying to break HIPAA — they're trying to do their jobs. But every message to a consumer LLM is a potential breach:

- **ChatGPT, Claude.ai, Gemini** — all retain prompts for model improvement unless you opt out (and most users never do).
- **Browser extension copilots** — autocomplete tools see clipboard content, form fields, and full page text. They transmit silently.
- **Your existing OpenAI SDK integrations** — one wrong `.env` or misconfigured `baseURL` and patient data routes to the cloud.

Under **WA MHMDA (My Health My Data Act)** — one of the strictest state health privacy laws in the US — this exposure doesn't just trigger HIPAA's 60-day breach notification window. It triggers Washington state's *private right of action*: any individual whose health data was collected without authorization can sue you directly, without a government complaint first. The behavioral health exposure (mental health, substance use, reproductive care) is specifically enumerated.

**phi-gate closes the gap.** Tag a request `X-PHI-Safe: true` and the gateway enforces: local model or 503. It never silently falls through to the cloud.

---

## How it works

```
Your app                phi-gate              Local Ollama
─────────               ─────────             ────────────
POST /v1/chat           X-PHI-Safe: true  →   llama3.2 (your hardware)
  /completions    →     (no cloud route)
                        phi=false, local down →  cloud backend (only with BAA)
```

- **OpenAI-compatible API** — point any OpenAI or Anthropic SDK at `http://localhost:8765` and it just works. One config change.
- **`X-PHI-Safe: true` policy** — when set, routing to cloud is architecturally impossible. If local Ollama is down, you get a 503, not a silent cloud fallback.
- **BAA gate** — cloud routing requires `CLOUD_BAA_ON_FILE=true` in config. Default is to block. Prevents accidental cloud routing before you have a signed Business Associate Agreement.
- **Redaction layer** — for cloud routes, HIPAA Safe Harbor identifiers (SSN, phone, email, dates, MBI, NPI, DEA numbers, IPs) are scrubbed before the request leaves your network.
- **Audit log** — every prompt + completion is SHA-256 hashed and written to append-only JSONL. 6-year retention is on you; phi-gate gives you the foundation.

---

## Quick start

### Prerequisites
- [Bun](https://bun.sh) ≥ 1.0 (or Node.js ≥ 22)
- [Ollama](https://ollama.ai) running locally with at least one model pulled

```bash
# Pull a model if you haven't
ollama pull llama3.2
```

### Install and run

```bash
git clone https://github.com/engindearing/phi-gate
cd phi-gate
bun install
cp .env.example .env
bun start
```

phi-gate starts on port **8765** by default.

### Test it

```bash
# Health check
curl http://localhost:8765/health

# Standard request — routes to local Ollama, falls back to cloud if configured
curl http://localhost:8765/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"llama3.2","messages":[{"role":"user","content":"Summarize hypertension treatment guidelines."}]}'

# PHI-safe request — local only, 503 if Ollama is down
curl http://localhost:8765/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "X-PHI-Safe: true" \
  -d '{"model":"llama3.2","messages":[{"role":"user","content":"Patient DOB 04/12/1965, chart #MR-88821. Summarize medications."}]}'
```

### Docker

```bash
docker compose up -d
```

Ollama is included in the compose file. Pull your model after startup:

```bash
docker exec phi-gate-ollama-1 ollama pull llama3.2
```

---

## Configuration

All configuration is via environment variables. See `.env.example` for the full list with comments.

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `8765` | Listen port |
| `LOCAL_URL` | `http://localhost:11434` | Ollama base URL |
| `LOCAL_MODEL` | `llama3.2` | Default local model |
| `CLOUD_URL` | _(disabled)_ | Optional cloud backend URL (OpenAI-compatible) |
| `CLOUD_MODEL` | `gpt-4o-mini` | Cloud model name |
| `CLOUD_API_KEY` | — | Cloud backend API key |
| `CLOUD_BAA_ON_FILE` | `false` | Set `true` only after signing a BAA with your provider |
| `REQUIRE_BAA` | `true` | Block cloud routes unless `CLOUD_BAA_ON_FILE=true` |
| `AUDIT_DIR` | `./audit` | Directory for audit JSONL files |
| `ADMIN_TOKEN` | _(disabled)_ | Bearer token for `/audit/recent` endpoint |

---

## API

phi-gate is a drop-in for the OpenAI API. Every existing SDK call works without code changes:

```python
# Python — one line change
from openai import OpenAI
client = OpenAI(base_url="http://localhost:8765/v1", api_key="not-used")
```

```typescript
// TypeScript
import OpenAI from 'openai';
const openai = new OpenAI({ baseURL: 'http://localhost:8765/v1', apiKey: 'not-used' });
```

### Endpoints

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/v1/chat/completions` | Chat completions (OpenAI-compatible) |
| `GET` | `/v1/models` | List available models |
| `GET` | `/health` | Health + backend status |
| `GET` | `/audit/recent` | Recent audit file path (requires `ADMIN_TOKEN`) |

### PHI routing header

Set `X-PHI-Safe: true` on any request to enforce local-only routing:

```http
POST /v1/chat/completions HTTP/1.1
X-PHI-Safe: true
Content-Type: application/json

{"model":"llama3.2","messages":[...]}
```

**What happens when local is down:**

```json
HTTP/1.1 503 Service Unavailable
{
  "error": {
    "message": "phi=true but local backend is unhealthy — refusing to route to cloud",
    "type": "service_unavailable",
    "code": "phi_local_unavailable"
  }
}
```

You get a hard stop. Not a silent data leak.

---

## Audit log

Every request writes one JSONL line to `AUDIT_DIR/audit-YYYY-MM-DD.jsonl`:

```json
{
  "requestId": "a3f2...",
  "ts": "2026-05-18T14:32:01.123Z",
  "routeType": "local",
  "model": "llama3.2",
  "phiFlag": true,
  "promptHash": "e3b0c44298fc...",
  "completionHash": "a8f5f167f44f...",
  "redactionCount": 0,
  "latencyMs": 1842,
  "clientIp": "127.0.0.1"
}
```

Prompts and completions are **never stored in plaintext** — only SHA-256 hashes. This means you can prove a specific message was processed (by hashing the original and comparing) without storing PHI in your audit trail. Per HIPAA 164.312(b) audit controls.

**Retention:** HIPAA requires 6 years. Rotate and archive these files according to your retention policy. phi-gate writes; retention is your ops problem.

---

## Redaction layer

When routing to cloud (only possible if `CLOUD_BAA_ON_FILE=true` and `phi=false`), phi-gate scrubs prompts before they leave your network:

| Pattern | Example | Replacement |
|---------|---------|-------------|
| SSN | `123-45-6789` | `[SSN-REDACTED]` |
| Phone | `(206) 555-1234` | `[PHONE-REDACTED]` |
| Email | `patient@example.com` | `[EMAIL-REDACTED]` |
| Date (DOB-style) | `04/12/1965` | `[DATE-REDACTED]` |
| Medicare MBI | `1EG4-TE5-MK72` | `[MBI-REDACTED]` |
| NPI | `NPI: 1234567890` | `[NPI-REDACTED]` |
| DEA number | `AB1234567` | `[DEA-REDACTED]` |
| IP address | `192.168.1.50` | `[IP-REDACTED]` |
| URL | `https://ehr.hospital.org/patient/...` | `[URL-REDACTED]` |
| Credit card | `4111 1111 1111 1111` | `[CC-REDACTED]` |

Redaction count is returned in `X-Redaction-Count` response header and logged in the audit trail.

**Limitation:** regex-based redaction catches structured identifiers, not free-text names or unstructured narratives. Use `X-PHI-Safe: true` + local routing for anything containing free-text patient data.

---

## Compliance posture

phi-gate is a technical control, not a compliance program. It helps with:

- **HIPAA 164.312(b)** — audit controls (every request logged with hash + metadata)
- **HIPAA 164.312(e)(1)** — transmission security (local-only enforcement for PHI)
- **WA MHMDA** — prevents unauthorized collection by consumer LLM providers

phi-gate does **not** replace:
- A signed BAA with any cloud provider you enable
- A HIPAA risk analysis (required under 164.308(a)(1))
- Employee training on PHI handling
- Legal review of your specific use case

---

## Roadmap

- [ ] Streaming support (`stream: true`)
- [ ] Per-route model override (send different PHI-safe requests to different local models)
- [ ] Structured PHI detection (ML-based, catches names/narratives)
- [ ] Prometheus metrics endpoint
- [ ] Multi-tenant routing (separate audit trails per client)

---

## Contributing

Issues and PRs welcome. For anything touching the PHI routing logic or audit trail, include a test case that demonstrates the behavior.

---

## License

Apache 2.0 — see [LICENSE](LICENSE).

---

*Built by [Engindearing](https://www.engindearing.soy) — web development and AI infrastructure for small healthcare organizations.*  
*Pillar A: [Website Audit Service](https://www.engindearing.soy) — we audit your site for PHI exposure risk.*
