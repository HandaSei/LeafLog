import { useEffect, useRef, useState } from "react";
import { Camera, FileUp, ScanText, X } from "lucide-react";
import { providers, TEXT_LIMIT, type AiSettings, type ImportKind, type ScanResult } from "@shared/ai-import";
import { acceptFiles, readSource, type Source } from "@/lib/ai-files";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

type Props = {
  kind: ImportKind;
  week: string;
  settings: AiSettings;
  reviewing: boolean;
  onScan: (result: ScanResult) => void;
};

export function ImportSource({ kind, week, settings, reviewing, onScan }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState("");
  const [source, setSource] = useState<Source>({ sheets: [], images: [] });
  const [sheet, setSheet] = useState(0);
  const [text, setText] = useState("");
  const [hint, setHint] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [scanning, setScanning] = useState(false);
  const request = useRef<AbortController>();
  useEffect(() => () => request.current?.abort(), []);
  const busy = scanning || loading;
  const images = source.images;
  const provider = providers[settings.provider];

  function clear() {
    setFile("");
    setSheet(0);
    setSource({ sheets: [], images: [] });
    setText("");
    setError("");
  }

  async function pick(file?: File) {
    if (!file || busy) return;
    clear();
    setLoading(true);
    try {
      const result = await readSource(file);
      setSource(result);
      setFile(file.name);
      setText(result.sheets[0]?.text ?? "");
    } catch (e) {
      setError((e as Error).message || "Couldn't read this file. Try a screenshot.");
    } finally {
      setLoading(false);
    }
  }

  async function scan() {
    if (busy) return;
    setError("");
    setScanning(true);
    const controller = new AbortController();
    request.current = controller;
    try {
      const response = await apiRequest("POST", "/api/ai/scan", {
        kind, week, revision: settings.revision, text, images, hint,
      }, controller.signal);
      const result: ScanResult = await response.json();
      if (!result.rows.length) {
        setError(result.warnings.join(" ") || "No shifts found. Try a clearer image or add a format hint.");
      } else onScan(result);
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message);
    } finally {
      setScanning(false);
    }
  }

  if (reviewing) return (
    <details className="rounded-md border bg-muted/30 text-sm">
      <summary className="p-3 cursor-pointer truncate font-medium">Compare with original{file && ": " + file}</summary>
      <div className="overflow-auto max-h-80 p-2 space-y-3">
        {images.length ? images.map((image, i) => <img className="w-full" key={i} alt={"Source page " + (i + 1)} src={image} />)
          : <pre className="text-xs">{text}</pre>}
      </div>
    </details>
  );

  return (
    <div className="space-y-4 text-sm">
      {!file && <div className="flex items-stretch gap-2" onDragOver={e => e.preventDefault()} onDrop={e => {
        e.preventDefault();
        if (e.dataTransfer.files.length > 1) setError("Choose one file at a time.");
        else pick(e.dataTransfer.files[0]);
      }}>
        <input ref={input} hidden type="file" accept={acceptFiles} onChange={e => {
          pick(e.target.files?.[0]);
          e.target.value = "";
        }} />
        <button type="button" disabled={busy} onClick={() => input.current?.click()}
          className="flex flex-1 items-center justify-center rounded-md border border-dashed border-primary/50 bg-primary/5 hover:bg-primary/10 transition-colors p-3 sm:p-5 gap-3">
          <FileUp className="shrink-0 text-primary" />
          <span className="text-left">
            <span className="font-medium block">{loading ? "Preparing preview..." : "Choose a photo or file"}</span>
            <span className="text-xs text-muted-foreground">PDF (up to 5 pages), XLSX, DOCX, CSV, text or image</span>
          </span>
        </button>
        <input ref={camera} hidden type="file" accept="image/*" capture="environment" onChange={e => {
          pick(e.target.files?.[0]);
          e.target.value = "";
        }} />
        <Button size="icon" className="h-auto w-12 sm:hidden" disabled={busy} variant="outline" aria-label="Take a photo"
          title="Take a photo" onClick={() => camera.current?.click()}><Camera /></Button>
      </div>}
      {file && <div className="flex items-center justify-between gap-2">
        <span className="truncate font-medium">{file}</span>
        <Button size="icon" variant="ghost" aria-label="Remove file" disabled={busy} onClick={clear}><X size={16} /></Button>
      </div>}
      {source.sheets.length > 1 && <label className="flex gap-2 items-center">
        Worksheet
        <select className="bg-background border rounded-md p-2 min-w-0 flex-1" value={sheet} disabled={busy}
          onChange={e => { setSheet(+e.target.value); setText(source.sheets[+e.target.value].text); }}>
          {source.sheets.map((s, i) => <option key={i} value={i}>{s.name}</option>)}
        </select>
      </label>}
      {images.length > 0 ? <div className="space-y-1">
        <p className="text-xs text-muted-foreground">{images.length} {images.length === 1 ? "page" : "pages"} selected</p>
        <div className="flex gap-2 overflow-auto bg-muted rounded-md p-2">
          {images.map((image, i) => <div key={i} className="relative shrink-0 max-w-full mx-auto">
            <img alt={"Page " + (i + 1)} src={image} className="object-contain max-h-56" />
            {images.length > 1 && <Button size="icon" variant="outline" aria-label={"Exclude page " + (i + 1)}
              className="absolute top-1 right-1 h-7 w-7" disabled={busy}
              onClick={() => setSource({ ...source, images: images.filter((_, n) => n !== i) })}><X size={14} /></Button>}
          </div>)}
        </div>
      </div> : <div className="space-y-1.5">
        <label htmlFor="source-text">{file ? "Text preview" : "Or paste a table or export"}</label>
        <Textarea id="source-text" value={text} spellCheck={false} disabled={busy}
          className="font-mono text-xs h-32 whitespace-pre overflow-auto" onChange={e => setText(e.target.value)}
          onPaste={e => {
            const image = e.clipboardData.files[0];
            if (!file && !text && image?.type.startsWith("image/")) {
              e.preventDefault();
              pick(image);
            }
          }}
          placeholder={kind === "schedule" ? "Employee   Mon   Tue   Wed..." : "Name   Date   In   Out"} />
        {text.length > TEXT_LIMIT && <p className="text-destructive">Split this export into sections of up to {TEXT_LIMIT.toLocaleString()} characters.</p>}
      </div>}
      <div className="space-y-1.5">
        <label htmlFor="source-hint">Format hint (optional)</label>
        <Input id="source-hint" value={hint} maxLength={400} disabled={busy} onChange={e => setHint(e.target.value)}
          placeholder={kind === "schedule" ? "R = rest day, C = closing at 22:00" : "DD/MM/YYYY, local time"} />
      </div>
      <div className="border-t pt-3 space-y-2">
        <p className="font-medium break-all">{provider.name} <span className="text-muted-foreground font-normal">/ {settings.model}</span></p>
        <p className="text-xs text-muted-foreground leading-relaxed">
          Scanning sends this preview{kind === "schedule" ? ", week" : ""} and hint to {provider.name}
          {settings.provider === "openrouter" ? " and its model provider" : ""}. Remove sensitive details first. Provider limits and charges may apply.
        </p>
        {error && <p role="alert" className="text-destructive break-words">{error}</p>}
        <div className="flex items-center justify-end gap-2">
          {scanning && <Button variant="outline" onClick={() => request.current?.abort()}>Stop scan</Button>}
          <Button disabled={busy || (!images.length && !text.trim()) || text.length > TEXT_LIMIT} onClick={scan}>
            <ScanText size={16} />{scanning ? "Scanning..." : "Scan and review"}
          </Button>
        </div>
      </div>
    </div>
  );
}
