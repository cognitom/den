// ダイアログとシート（Dialog.tsx）。開いた形で置き、閉じたらボタンで開き直す。
import type { Story } from "@ladle/react";
import { useState } from "react";
import { Button } from "./Button.tsx";
import { Dialog, DialogActions, DialogLead } from "./Dialog.tsx";
import { TextField } from "./TextField.tsx";

function Opened({ shape }: { shape: "dialog" | "sheet" }) {
  const [open, setOpen] = useState(true);
  const close = () => setOpen(false);
  return (
    <>
      <Button onPress={() => setOpen(true)}>{shape === "sheet" ? "シートを開く" : "ダイアログを開く"}</Button>
      {shape === "sheet" ? (
        <Dialog shape="sheet" isOpen={open} onOpenChange={setOpen} title="リポジトリを追加">
          <TextField label="リポジトリ（1 行に 1 つ）" multiline defaultValue={"cognitom/den\ncognitom/den-dev"} />
          <DialogActions>
            <Button onPress={close}>やめる</Button>
            <Button tone="fill" onPress={close}>
              追加（2）
            </Button>
          </DialogActions>
        </Dialog>
      ) : (
        <Dialog isOpen={open} onOpenChange={setOpen} title="🦊 den をおいとまさせますか">
          <DialogLead>受け持っているイシューは、ほかの担当に移ります。</DialogLead>
          <DialogActions start={<Button tone="text" onPress={close}>あとで</Button>}>
            <Button onPress={close}>やめる</Button>
            <Button tone="danger" onPress={close}>
              おいとま
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </>
  );
}

export const Centered: Story = () => <Opened shape="dialog" />;
Centered.storyName = "ダイアログ";

export const Sheet: Story = () => <Opened shape="sheet" />;
Sheet.storyName = "シート";
