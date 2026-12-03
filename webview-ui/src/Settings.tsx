import { useState } from "react";
import { PRESETS, getPreset, type ProviderId } from "../../src/providers/presets";
import type { Mode, SidebarSettings } from "../../src/shared/types";

interface Props {
  settings: SidebarSettings;
  save: (values: SidebarSettings & { apiKey?: string }) => void;
}

export function Settings({ settings, save }: Props) {
  const [form, setForm] = useState(settings);
  const [key, setKey] = useState("");
  const preset = getPreset(form.provider);
  return (
    <form
      className="settings"
      onSubmit={(event) => {
        event.preventDefault();
        save({ ...form, ...(key.trim() ? { apiKey: key.trim() } : {}) });
        setKey("");
      }}
    >
      <h2>Settings</h2>
      <p>Changes apply to future tasks. They do not change a running task.</p>
      <label>
        Provider
        <select
          value={form.provider}
          onChange={(e) => {
            setForm({ ...form, provider: e.target.value as ProviderId, model: "", baseUrl: "" });
            setKey("");
          }}
        >
          {Object.entries(PRESETS).map(([id, p]) => (
            <option key={id} value={id}>
              {p.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Model
        <input
          list="models"
          value={form.model}
          placeholder={preset?.defaultModel || "Model or deployment ID"}
          required={!preset?.defaultModel}
          onChange={(e) => setForm({ ...form, model: e.target.value })}
        />
        <datalist id="models">
          {preset?.models.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </label>
      <label>
        Base URL override
        <input
          type="url"
          value={form.baseUrl}
          placeholder={preset?.baseUrl || "Provider endpoint"}
          onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
        />
        <small>Only use an endpoint you trust with your key and task data.</small>
      </label>
      <label>
        API key
        <input
          type="password"
          autoComplete="off"
          value={key}
          placeholder="Leave blank to keep the stored key"
          onChange={(e) => setKey(e.target.value)}
        />
      </label>
      <label>
        Default mode
        <select
          value={form.defaultMode}
          onChange={(e) => setForm({ ...form, defaultMode: e.target.value as Mode })}
        >
          <option value="plan">Plan</option>
          <option value="act">Act</option>
        </select>
      </label>
      <fieldset>
        <legend>Auto-approve</legend>
        {(
          [
            ["autoApproveRead", "Read-only operations"],
            ["autoApproveEdit", "File edits"],
            ["autoApproveCommand", "Working-directory query (pwd) only"],
          ] as const
        ).map(([name, label]) => (
          <label className="inline" key={name}>
            <input
              type="checkbox"
              checked={form[name]}
              onChange={(e) => setForm({ ...form, [name]: e.target.checked })}
            />
            {label}
          </label>
        ))}
      </fieldset>
      <button type="submit">Save settings</button>
    </form>
  );
}
