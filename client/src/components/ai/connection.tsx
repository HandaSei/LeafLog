import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ExternalLink, Plug, Trash2 } from "lucide-react";
import { aiConfig, providers, type AiSettings, type Provider } from "@shared/ai-import";
import { useAuth } from "@/lib/auth";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const url = "/api/ai/settings";

export function useAiSettings() {
  const { user } = useAuth();
  return useQuery<AiSettings>({
    queryKey: [url, user?.id],
    queryFn: async ({ signal }) => (await apiRequest("GET", url, undefined, signal)).json(),
    staleTime: 0,
    retry: false,
  });
}

export function AiConnection({ settings }: { settings: AiSettings }) {
  const { user } = useAuth();
  const [provider, setProvider] = useState(settings.provider);
  const [model, setModel] = useState(settings.model);
  const [key, setKey] = useState("");
  const [pending, setPending] = useState("");
  const [message, setMessage] = useState({ text: "", error: false });
  const [removing, setRemoving] = useState(false);
  const reuse = settings.configured && provider === settings.provider;
  const valid = aiConfig.safeParse({ provider, model }).success && (key.trim() || reuse);
  const reset = () => {
    setMessage({ text: "", error: false });
    setRemoving(false);
  };

  async function submit(action: "save" | "test" | "remove") {
    if (pending) return;
    setPending(action);
    reset();
    try {
      // Keep secrets out of the query/mutation cache, even during a failed request.
      const body = { provider, model: model.trim(), apiKey: key.trim() || undefined };
      if (action === "test") {
        await apiRequest("POST", "/api/ai/test", body);
        setMessage({ text: "Connection successful. Photos and PDFs require a vision model.", error: false });
      } else {
        const response = action === "save" ? await apiRequest("PUT", url, body) : await apiRequest("DELETE", url);
        const saved: AiSettings = await response.json();
        await queryClient.cancelQueries({ queryKey: [url, user?.id] });
        queryClient.setQueryData([url, user?.id], saved);
        setKey("");
        setModel(saved.model);
        setProvider(saved.provider);
        setMessage({ text: saved.configured ? "Connection saved." : "Connection removed.", error: false });
      }
    } catch (e) {
      setMessage({ text: (e as Error).message, error: true });
    } finally {
      setPending("");
    }
  }

  return (
    <fieldset disabled={!!pending} className="space-y-4 min-w-0 text-sm">
      <div className="grid gap-3 sm:grid-cols-[1fr_1.5fr]">
        <div className="space-y-1.5">
          <label htmlFor="ai-provider">Provider</label>
          <Select value={provider} disabled={!!pending} onValueChange={(v: Provider) => {
            reset();
            setKey("");
            setModel(v === settings.provider ? settings.model : providers[v].model);
            setProvider(v);
          }}>
            <SelectTrigger id="ai-provider"><SelectValue /></SelectTrigger>
            <SelectContent>
              {Object.entries(providers).map(([id, p]) => <SelectItem key={id} value={id}>{p.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5 min-w-0">
          <label htmlFor="ai-model">Model ID</label>
          <Input id="ai-model" value={model} autoCapitalize="none" spellCheck={false} maxLength={160}
            placeholder={providers[provider].model} onChange={e => { reset(); setModel(e.target.value); }} />
        </div>
      </div>
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="ai-key">API key</label>
          <a className="text-xs underline inline-flex gap-1 items-center" href={providers[provider].keys}
            target="_blank" rel="noopener noreferrer">Get a key <ExternalLink size={13} /></a>
        </div>
        <Input type="password" autoComplete="new-password" autoCapitalize="none" spellCheck={false}
          id="ai-key" value={key} maxLength={512} placeholder={reuse ? "Key saved. Enter a new key to replace it." : providers[provider].name + " API key"}
          onChange={e => { reset(); setKey(e.target.value); }} />
        <p className="text-xs text-muted-foreground leading-relaxed">
          {provider === "openrouter" && model === "openrouter/free" ? "Free models vary in availability. " : "Your provider may charge for tests and scans. "}
          Keys are encrypted on the server. Scans send the selected content to your provider.
        </p>
      </div>
      {message.text && <p role="status" className={message.error ? "text-destructive" : "text-primary"}>{message.text}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {removing ? <>
          <p className="w-full">Remove the saved key from LeafLog?</p>
          <Button size="sm" variant="outline" onClick={reset}>Keep key</Button>
          <Button size="sm" variant="destructive" onClick={() => submit("remove")}>Remove key</Button>
        </> : <>
          <Button size="sm" disabled={!valid || !!pending} onClick={() => submit("save")}>
            <Check size={15} />{pending === "save" ? "Saving..." : "Save connection"}
          </Button>
          <Button size="sm" variant="outline" disabled={!valid || !!pending} onClick={() => submit("test")}>
            <Plug size={15} />{pending === "test" ? "Testing..." : "Test connection"}
          </Button>
          {settings.configured && <Button className="ml-auto" variant="ghost" size="icon" title="Remove connection"
            aria-label="Remove connection" onClick={() => setRemoving(true)}><Trash2 size={16} /></Button>}
        </>}
      </div>
    </fieldset>
  );
}

export function ConnectionPanel() {
  const settings = useAiSettings();
  if (settings.isError) return <Button variant="outline" onClick={() => settings.refetch()}>Retry loading AI settings</Button>;
  if (!settings.data) return <p className="text-sm text-muted-foreground">Loading connection...</p>;
  return <AiConnection settings={settings.data} />;
}
