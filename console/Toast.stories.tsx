// トースト（Toast.tsx）。開いたときに 2 つ出しておき（消さない）、ボタンで足す。
import type { Story } from "@ladle/react";
import { useEffect } from "react";
import { Button } from "./Button.tsx";
import { Toasts, toast } from "./Toast.tsx";
import { Board, Cell, Row } from "./story.tsx";

export const Toast: Story = () => {
  useEffect(() => {
    const closers = [toast("#1346 をコピーしました", 0), toast("ログアウトできませんでした。den から応答がありません", 0)];
    return () => {
      for (const close of closers) close();
    };
  }, []);
  return (
    <>
      <Board title="トースト">
        <Row label="出す">
          <Cell label="4.2 秒で消える">
            <Button onPress={() => toast("保存しました")}>トーストを出す</Button>
          </Cell>
        </Row>
      </Board>
      <Toasts />
    </>
  );
};
Toast.storyName = "トースト";
