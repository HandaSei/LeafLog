import type { FormEvent } from "react";
import { Delete, StickyNote } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import type { SteepInPalette } from "@/lib/steepin-palette";
import "./passcode-dialog.css";

interface PasscodeDialogProps {
  open: boolean;
  onDismiss: () => void;
  onSubmit: (event: FormEvent) => void;
  pending: boolean;
  passcode: string;
  onPasscodeChange: (value: string) => void;
  note: string;
  onNoteChange: (value: string) => void;
  palette: SteepInPalette;
  font: string;
}

export function PasscodeDialog({
  open, onDismiss, onSubmit, pending, passcode, onPasscodeChange, note, onNoteChange, palette: t, font,
}: PasscodeDialogProps) {
  function press(key: string) {
    if (key === "delete") {
      onPasscodeChange(passcode.slice(0, -1));
      navigator.vibrate?.(5);
    } else if (passcode.length < 6) {
      onPasscodeChange(passcode + key);
      navigator.vibrate?.(10);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !pending) onDismiss(); }}>
      <DialogContent
        className={`steepin-dialog steepin-passcode max-w-sm rounded-lg ${font} ${t.dialogBg} ${t.pinBtnBorder}`}
        style={{ color: t.dialogTitle }}
        fixedHeader={<DialogTitle className="text-xl font-medium">Enter Passcode</DialogTitle>}
      >
        <form onSubmit={onSubmit} className="min-h-0 overflow-y-auto overscroll-contain">
          <div className="steepin-pad flex flex-col items-center">
            <DialogDescription className="text-sm" style={{ color: t.dialogDesc }}>
              Enter your 4-6 digit passcode.
            </DialogDescription>
            <div className="flex items-center gap-3" role="status" aria-label={`${passcode.length} digits entered`}>
              {Array.from({ length: 6 }, (_, index) => (
                <span key={index} className={`size-2.5 rounded-full ${t.pinDot} ${index >= passcode.length ? "opacity-20" : ""}`} />
              ))}
            </div>
            <div className="grid w-full max-w-[17rem] grid-cols-3 gap-2">
              {["1","2","3","4","5","6","7","8","9","0","delete"].map((key) => (
                <button
                  key={key}
                  type="button"
                  disabled={pending}
                  aria-label={key === "delete" ? "Delete digit" : key}
                  onClick={() => press(key)}
                  className={`flex items-center justify-center rounded-lg border text-xl tabular-nums transition-colors active:opacity-70 ${key === "0" ? "col-start-2" : ""} ${t.pinBtnBorder} ${t.pinBtnBg} ${t.pinBtnHover}`}
                  style={{ color: key === "delete" ? t.pinBackText : t.pinBtnText }}
                >
                  {key === "delete" ? <Delete className="size-6" /> : key}
                </button>
              ))}
            </div>
          </div>
          <div className="steepin-note flex min-w-0 flex-col gap-1.5">
            <label htmlFor="steepin-note" className="flex items-center gap-1.5 text-sm font-medium" style={{ color: t.noteLabelColor }}>
              <StickyNote className="size-4" />
              Add a note
              <span className="text-xs font-normal" style={{ color: t.dialogDesc }}>(optional)</span>
              <span className="ml-auto text-xs font-normal tabular-nums" style={{ color: t.dialogDesc }}>{note.length}/200</span>
            </label>
            <Textarea
              id="steepin-note"
              value={note}
              disabled={pending}
              onChange={(e) => onNoteChange(e.target.value)}
              className={`min-h-0 resize-none rounded-md text-base ${t.noteInputBg} ${t.noteInputBorder}`}
              style={{ color: t.dialogTitle }}
              maxLength={200}
              data-testid="input-steepin-note"
            />
            <div className="mt-1 flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={onDismiss} disabled={pending} className={`${t.buttonText} ${t.buttonHoverBg} ${t.buttonHoverText}`}>
                Cancel
              </Button>
              <Button type="submit" className={`${t.confirmBtnBg} ${t.confirmBtnHover} min-w-24 text-white`} disabled={passcode.length < 4 || pending}>
                {pending ? "Verifying..." : "Confirm"}
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
