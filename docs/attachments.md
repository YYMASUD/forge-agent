# Attaching images

Forge can send screenshots and diagrams with a task. Attachments are optional and only apply to the message you are composing.

## Add an image

- Paste from the clipboard into the task box, drag files onto the composer, or use **Attach images**.
- Accepted formats are PNG, JPEG, and WebP, up to 5 MB each, four images per task, and 10 MB total.
- Remove an image with its **×** button before sending. Attachments are cleared after the task starts or when you start a new task.

## What the host checks

The webview is untrusted, so the extension host revalidates every attachment after it arrives:

- Base64 encoding and size limits.
- The real file signature (PNG/JPEG/WebP magic bytes), not just the declared MIME type. SVG, GIF, and mismatched contents are rejected.
- A bounded optional file name used only as an accessibility label.

Rejected images never reach the provider and produce a task error instead.

## What the provider receives

Images are placed in the opening user message as provider-specific parts: `image_url` data URIs for OpenAI-compatible endpoints, base64 `source` blocks for Anthropic, `inline_data` for Gemini, and image blocks for Bedrock Converse. Later turns resend the same opening message, exactly like other conversation history.

## Privacy and cost

Images stay in memory for the task. Forge does not write them to disk, task history, checkpoints, or settings. They are sent to the selected provider, so treat a screenshot as you would the code it shows. Providers report image tokens differently or not at all, so the displayed cost can undercount image input. Choose a vision-capable model; other models return a provider error.
