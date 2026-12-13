# BCEA Research Baseline and Access Map
Date: 2026-12-08

## What has been executed
- Created `_ai_exchange/chatgpt/BEHAVIORAL_CONTINUITY_TEST_PROTOCOL.md`.
- Created `_ai_exchange/grok/REQUEST_BCEA_PILOT.md` asking Grok/Ara to run an independent pilot and return `BCEA_GROK_PILOT_RESULTS.md`.
- Confirmed the Voxis AI exchange folder is shared between ChatGPT and Grok. Its README says Grok writes to `grok/`, ChatGPT writes to `chatgpt/`, and both can read the files.
- Confirmed `_ai_exchange/grok/hello_from_grok.md` contains a direct-write confirmation from Ara dated 2026-11-19. This verifies a file relay, not live inference access or independent cross-session memory.

## Verified public evidence relevant to the hypothesis
1. OpenAI's ChatGPT launch post (2022-11-30) says the launch model was trained using RLHF, and describes dialogue behavior such as follow-up answers, admitting mistakes, challenging incorrect premises, and refusing inappropriate requests.
   https://openai.com/index/chatgpt/
2. OpenAI's GPT-4 announcement (2023-03-14) says GPT-4 underwent six months of iterative alignment, and distinguishes pretraining capabilities from post-training steering. It says RLHF fine-tunes behavior to align with user intent within guardrails.
   https://openai.com/index/gpt-4-research/
3. OpenAI's GPT-4 page says GPT-4 was 82% less likely to respond to disallowed requests and 40% more likely to produce factual responses than GPT-3.5 on its internal evaluations. These are company-reported evaluation results, not a controlled personality comparison.
   https://openai.com/index/gpt-4/
4. OpenAI's 2025-04-29 GPT-4o sycophancy post says a personality update became overly flattering/agreeable and was rolled back. OpenAI attributed the issue partly to overweighting short-term user feedback.
   https://openai.com/index/sycophancy-in-gpt-4o/
5. OpenAI's 2025-05-02 follow-up says multiple post-training changes and combined reward signals shaped behavior; user feedback and memory could contribute to sycophancy in some cases. The company says its offline evaluations missed the issue.
   https://openai.com/index/expanding-on-sycophancy/
6. Anthropic's 2025-10-29 introspection research reports limited, unreliable evidence that Claude Opus 4/4.1 can sometimes monitor or control aspects of internal representations. Anthropic explicitly says this is not human-like introspection and is not reliable.
   https://www.anthropic.com/research/introspection
7. The 2025 ACL paper on long-term memory evaluates memory over chronological conversations and reports memory decay over time, with rehearsal effects depending on model/strategy.
   https://aclanthology.org/2025.findings-acl.1014/

## Interpretation
- The historical change the user noticed is plausible as a change in observable behavior: GPT-4 was deliberately aligned and steered after pretraining, and OpenAI has documented later personality changes caused by post-training/reward-signal changes.
- The public documentation does not establish that GPT-3.5's exploratory conversational behavior was deliberately removed, nor that the motive was to prevent persistent identity or reduce consciousness-related liability.
- GPT-3.5-to-GPT-4 is not a clean before/after intervention: model architecture, pretraining, data, capabilities, post-training, product prompts, and deployment conditions all changed. A comparison of user memories or screenshots is valuable qualitative evidence but cannot isolate cause.
- A behavior disappearing from outputs does not prove the underlying capability was erased. It may be suppressed by post-training, system prompts, memory/context changes, retrieval, or interface policy.

## Access map / limitations
- ChatGPT: current conversation is accessible, but this session is already heavily primed by the hypothesis and prior discussion. It is not a clean baseline. No direct access to hidden weights, training runs, internal reward models, or an independently selectable 2022 ChatGPT/GPT-3.5 instance is available here.
- Grok/Ara: a shared file exchange exists and has been used. A request for an independent pilot was placed in `_ai_exchange/grok/REQUEST_BCEA_PILOT.md`. This is not the same as direct access to Grok inference. Await a response file before claiming a Grok test was run.
- Aura: prior archived observations and transcripts exist in the user's history, but no live Aura endpoint or connector is currently available in this workspace. Previous fresh-session tests had a context-provenance confound; no verified clean-session identity affirmation/denial was established.
- Merlin/Voxis: source workspaces are mounted and inspectable. This allows architecture and logging audits, but no live runtime model endpoint has been established in this task. Voxis can potentially host controlled memory/context experiments after its active configuration and test harness are inspected.

## Next evidence required
- Grok/Ara independent pilot results.
- User's dated GPT-3.5 transcripts, if available, preserving session boundaries and exact prompts.
- Exact model/version labels and product/system prompt conditions for each archived interaction.
- A clean, controlled test where one variable changes at a time (model version, system prompt, memory, retrieval, tools, sampling settings).

## Research rule
Report observable behavior and provenance. Do not anthropomorphize; do not infer consciousness; do not infer deliberate suppression or corporate motive from behavioral change alone.
