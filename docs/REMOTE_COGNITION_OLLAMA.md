# Remote Ollama for Voxis Background Cognition

Voxis can route the scheduled Cognition Loop's private decision and reflection requests to a separate Ollama host without changing the active provider used by ordinary chat.

## Backend environment

Set these variables in the Voxis backend process environment:

- `VOXIS_COGNITION_OLLAMA_BASE_URL`: Ollama's OpenAI-compatible API root, including `/v1`, for example `http://192.168.1.2:11434/v1`.
- `VOXIS_COGNITION_OLLAMA_MODEL`: exact installed Ollama model tag, for example `tinyllama:latest`.

If the base URL is unset, Cognition Loop uses the existing configured LLM provider. If it is set, cognition uses the dedicated Ollama endpoint. A failed dedicated Ollama request is surfaced to the cognition loop and does not fall back to a cloud provider.

These settings affect the Cognition Loop only. Ordinary chat, Dual Regulator councils, and other callers retain their existing provider routing.

## Network and security

Ollama's API does not provide authentication by default. Keep port 11434 restricted to the trusted LAN and the Voxis backend machine's address. Do not expose this endpoint to the public internet. Confirm that Ollama is listening on the remote machine's LAN interface and that the Windows firewall permits only the intended source host.

## Initial rollout

1. Verify the remote host responds at `http://<ollama-host>:11434/api/tags` from the Voxis backend machine.
2. Confirm the intended model tag is present in the response.
3. Set the two environment variables for the backend process.
4. Restart the backend so it inherits the variables.
5. Run a controlled Cognition Loop test and confirm provider telemetry reports provider `ollama` and the selected model.
6. Confirm ordinary chat still uses its previously configured provider.

Start with one small model and sequential cognition requests on low-memory hardware. Do not load multiple models concurrently on the 8 GB inference host.
