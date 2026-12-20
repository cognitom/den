// 吹き出し（Bubble.tsx）。届いた・送った、長い文、要約がまだないとき、フラグ、届かなかったとき、詳細に出しているとき、長押しのメニュー、タイムライン。
import type { Story } from "@ladle/react";
import { useState } from "react";
import { Bubble } from "./Bubble.tsx";
import { MenuItem } from "./Menu.tsx";
import { Board, Column, Row } from "./story.tsx";

const LONG =
  "ホームの列の幅を 460px にそろえ、タイムラインの段の間の線を点線と時刻に替えました。長い文は吹き出しの幅で折り返し、URL のような切れ目のない字も折り返します: https://github.com/cognitom/den-dev/pull/1364/files#diff-0123456789abcdef";

function Flagged() {
  const [on, setOn] = useState(true);
  const [picked, setPicked] = useState(false);
  return (
    <Bubble
      side="received"
      flagged={on}
      picked={picked}
      onPress={() => setPicked((p) => !p)}
      menu={<MenuItem id="flag">{on ? "フラグを外す" : "要約がおかしい"}</MenuItem>}
      onMenuAction={() => setOn((v) => !v)}
    >
      長押しでフラグのメニューを開く吹き出し
    </Bubble>
  );
}

export const Bubbles: Story = () => (
  <>
    <Board title="吹き出し（メンバーの列）">
      <Row label="届いた・送った">
        <Column testId="bubbles">
          <Bubble side="received" onPress={() => {}}>
            レビューの指摘を直しました
          </Bubble>
          <Bubble side="sent" onPress={() => {}}>
            ありがとう。マージします
          </Bubble>
        </Column>
      </Row>
      <Row label="長い文">
        <Column>
          <Bubble side="received">{LONG}</Bubble>
          <Bubble side="sent">{LONG}</Bubble>
        </Column>
      </Row>
      <Row label="要約がまだない">
        <Column testId="bubbles-pending">
          <Bubble side="received" pending onPress={() => {}} />
          <Bubble side="sent" pending flagged />
        </Column>
      </Row>
      <Row label="印">
        <Column testId="bubbles-marks">
          <Bubble side="received" flagged>
            フラグの付いた要約
          </Bubble>
          <Bubble side="sent" flagged miss="届かず">
            届かなかった送信
          </Bubble>
          <Bubble side="sent" miss="断られた">
            断られた送信
          </Bubble>
          <Bubble side="received" picked>
            詳細に出している吹き出し
          </Bubble>
        </Column>
      </Row>
      <Row label="長押し">
        <Column>
          <Flagged />
        </Column>
      </Row>
    </Board>
    <Board title="吹き出し（ホームのタイムライン）">
      <Row label="タイムライン">
        <Column testId="bubbles-timeline">
          <Bubble side="received" place="timeline" onPress={() => {}}>
            タイムラインの吹き出しは、どちらも左に置き、字を選べる
          </Bubble>
          <Bubble side="sent" place="timeline" flagged>
            {LONG}
          </Bubble>
          <Bubble side="received" place="timeline" pending />
          <Bubble side="received" place="timeline" onPress={() => {}} menu={<MenuItem id="flag">要約がおかしい</MenuItem>}>
            長押しでメニューを開くタイムラインの吹き出し（字は選ばない）
          </Bubble>
          <Bubble side="sent" place="timeline" flagged miss="断られた">
            タイムラインの送った吹き出し
          </Bubble>
        </Column>
      </Row>
    </Board>
  </>
);
Bubbles.storyName = "吹き出し";
