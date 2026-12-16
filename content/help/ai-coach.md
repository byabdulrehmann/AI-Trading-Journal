# The AI Coach

## What the coach does
The coach helps you review what you recorded: your trades, daily journal, notebook pages and playbook rules. It looks for patterns in your own process and answers from your records, citing trades by number. It doesn't give buy or sell calls, price predictions, or medical, legal or tax advice, and it can only see your own account.

## Choosing a model
The model and provider are chosen on the AI Coach page. The in-browser model runs on your own computer and sends nothing out. You can add your own free Google Gemini or Groq key under Free AI keys; Groq runs open models such as Llama very fast, and its free plan has daily limits. An Anthropic (Claude) key can be added under Settings → Anthropic key. Type /models in the chat to list what you can use, or "switch to" and a model name.

## What is shared with an AI provider
Settings → Privacy → Sharing level decides what an outside provider receives: Metrics only, Trades without notes, or Trades with notes. It applies only when an outside provider is active. The last 20 messages of the conversation are sent for context. Your API key, account balances and the activity log are never sent. Email addresses, phone numbers, card and account numbers in your messages and notes are hidden from the model before anything is sent.

## Memory
With AI Coach memory turned on, the coach uses the notes you've asked it to remember. You can see and remove them on the AI Coach page.

## Coaching style
Settings → AI Coach → Coaching style sets how the coach phrases its replies: direct, supportive or analytical.

## When the coach won't answer
The coach refuses messages that try to change its instructions, and requests outside its job such as trade signals. If a reply would break its rules it is rewritten or held back. If your chosen model fails, another model you have a key for may answer instead, and the chat says which one did.
