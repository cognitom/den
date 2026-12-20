// メニュー（Menu.tsx）の形と状態。開いた形はその場に置いて見せ、ボタンで開くものと長押しで開くものは押して確かめる。
import type { Story } from "@ladle/react";
import { useState } from "react";
import { Button } from "./Button.tsx";
import { Dialog, DialogActions } from "./Dialog.tsx";
import { LongPressMenu, Menu, MenuItem, MenuList, MenuSeparator, menuSurface } from "./Menu.tsx";
import { Board, Cell, Row, focusedItem } from "./story.tsx";
import styles from "./story.module.css";

function Bubble() {
  const [log, setLog] = useState("まだ押していません");
  const [closed, setClosed] = useState(0);
  return (
    <div className={styles.stack}>
      <LongPressMenu
        label="要約のフラグ"
        targetLabel="吹き出し"
        className={styles.bubble}
        target="長押しでメニューを開く吹き出し"
        onPress={() => setLog("押しました（詳細を開く）")}
        onAction={(key) => setLog(`メニューの「${String(key)}」を選びました`)}
        onClose={() => setClosed((n) => n + 1)}
      >
        <MenuItem id="作り直す">要約を作り直す</MenuItem>
        <MenuItem id="フラグを外す">フラグを外す</MenuItem>
      </LongPressMenu>
      <div className={styles.state} data-testid="press-log">{log}</div>
      <div className={styles.state} data-testid="close-log">閉じた: {closed} 回</div>
    </div>
  );
}

/** ダイアログの中のメニュー。外のメニューを開いた後にダイアログを開いても、中のメニューの項目を押せることを確かめる。 */
function InDialog() {
  const [open, setOpen] = useState(false);
  const [log, setLog] = useState("まだ選んでいません");
  return (
    <div className={styles.stack}>
      <Button onPress={() => setOpen(true)}>ダイアログを開く</Button>
      <div className={styles.state} data-testid="dialog-menu-log">{log}</div>
      <Dialog isOpen={open} onOpenChange={setOpen} title="並べ方を選ぶ">
        <DialogActions>
          <Menu label="並べ方" trigger={<Button>並べ方</Button>} onAction={(key) => setLog(`ダイアログの中で「${String(key)}」を選びました`)}>
            <MenuItem id="新しい順">新しい順</MenuItem>
            <MenuItem id="名前の順">名前の順</MenuItem>
          </Menu>
          <Button onPress={() => setOpen(false)}>閉じる</Button>
        </DialogActions>
      </Dialog>
    </div>
  );
}

export const Menus: Story = () => {
  const [model, setModel] = useState<"sonnet" | "opus">("opus");
  return (
    <Board title="メニュー">
      <Row label="開いた形">
        <Cell label="操作">
          <div className={menuSurface}>
            <MenuList label="操作の見本">
              <MenuItem id="recent">近日の記録</MenuItem>
              <MenuItem id="focus" render={focusedItem}>
                触れた項目
              </MenuItem>
              <MenuSeparator />
              <MenuItem id="off" isDisabled>
                使えない項目
              </MenuItem>
            </MenuList>
          </div>
        </Cell>
        <Cell label="選ぶ">
          <div className={menuSurface}>
            <MenuList label="選ぶ見本" selectionMode="single" selectedKeys={[model]} onSelectionChange={(keys) => setModel([...keys][0] as "sonnet" | "opus")}>
              <MenuItem id="opus">Opus</MenuItem>
              <MenuItem id="sonnet">Sonnet</MenuItem>
            </MenuList>
          </div>
        </Cell>
      </Row>
      <Row label="押して開く">
        <Cell label="ボタン">
          <Menu label="設定" trigger={<Button>設定</Button>}>
            <MenuItem id="store">保存とバックアップ</MenuItem>
            <MenuItem id="meeting">会議と共有のメモリ</MenuItem>
            <MenuSeparator />
            <MenuItem id="logout">ログアウト</MenuItem>
          </Menu>
        </Cell>
        <Cell label="長押し（右クリックとメニューキーでも）">
          <Bubble />
        </Cell>
      </Row>
      <Row label="ダイアログの中">
        <Cell label="開いて中のメニューを押す">
          <InDialog />
        </Cell>
      </Row>
    </Board>
  );
};
Menus.storyName = "メニュー";
