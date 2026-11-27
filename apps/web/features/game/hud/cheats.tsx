'use client';

import { useState } from 'react';
import { Wand2 } from 'lucide-react';
import { Button } from '@groundtruth/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@groundtruth/ui/components/dialog';
import { Input } from '@groundtruth/ui/components/input';
import { Kbd } from '@groundtruth/ui/components/kbd';
import { Label } from '@groundtruth/ui/components/label';
import { Switch } from '@groundtruth/ui/components/switch';
import { toast } from '@groundtruth/ui/components/sonner';
import { CHEAT_INFO, ONE_SHOT_CODES, enterCheat, setCheat } from '../cheats';
import { useGame } from '../store';

/** Cheat codes: type one (` opens this) or flip the switches. */
export function CheatDialog() {
  const open = useGame((s) => s.showCheats);
  const cheats = useGame((s) => s.cheats);
  const set = useGame((s) => s.set);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = (e: { preventDefault(): void }) => {
    e.preventDefault();
    const msg = enterCheat(code);
    if (!msg) {
      setError('Unknown code');
      return;
    }
    toast.success(`Cheat: ${msg}`);
    setCode('');
    setError(null);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        set({ showCheats: o });
        setError(null);
      }}
    >
      <DialogContent className="game-theme pointer-events-auto max-h-[90vh] overflow-y-auto sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Wand2 className="size-5" /> Cheats
          </DialogTitle>
          <DialogDescription>
            Type a code, or flip a switch. Open this any time with <Kbd>`</Kbd>.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex gap-2">
          <Input
            autoFocus
            value={code}
            onChange={(e) => {
              // Letters only (the ` that opened this dialog would otherwise land in the box).
              setCode(e.target.value.replace(/[^a-z0-9]/gi, ''));
              setError(null);
            }}
            placeholder="Enter code"
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            className="font-mono uppercase"
            aria-invalid={!!error}
          />
          <Button type="submit">Enter</Button>
        </form>
        {error && <p className="-mt-2 text-sm text-destructive">{error}</p>}
        <div className="flex flex-col gap-3 rounded-lg border p-3">
          {CHEAT_INFO.map((c) => (
            <div key={c.key} className="flex items-center justify-between gap-4">
              <div className="flex flex-col">
                <Label htmlFor={`cheat-${c.key}`}>
                  {c.label} <Kbd className="font-mono">{c.code}</Kbd>
                </Label>
                <span className="text-xs text-muted-foreground">{c.hint}</span>
              </div>
              <Switch
                id={`cheat-${c.key}`}
                checked={cheats[c.key]}
                onCheckedChange={(v) => setCheat(c.key, v)}
              />
            </div>
          ))}
        </div>
        <ul className="flex flex-col gap-1.5 text-sm">
          {ONE_SHOT_CODES.map((c) => (
            <li key={c.code} className="flex items-center justify-between gap-2">
              <button
                type="button"
                className="font-mono text-xs"
                onClick={() => {
                  const msg = enterCheat(c.code);
                  if (msg) toast.success(`Cheat: ${msg}`);
                }}
              >
                <Kbd>{c.code}</Kbd>
              </button>
              <span className="text-muted-foreground">{c.hint}</span>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
