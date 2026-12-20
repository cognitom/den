// カード（Card.tsx）。地の上に置いた列のカードと、カードの中の囲み。中身の多いとき・長い文・空のとき。
import type { Story } from "@ladle/react";
import { Badge } from "./Badge.tsx";
import { Box, Card } from "./Card.tsx";
import { AllGreenMark, PrIcon } from "./icons.tsx";
import { Switch } from "./Switch.tsx";
import { Board } from "./story.tsx";
import styles from "./story.module.css";

/** PR の枠の見本。左に PR の行を縦に並べ、右の欄にマージ権のスイッチ。 */
function PrBox({ long = false }: { long?: boolean }) {
  return (
    <Box data-testid={long ? "box-long" : "box"}>
      <div className={styles.prs}>
        <div className={styles.prl}>
          <div className={styles.pr}>
            <PrIcon />
            <span>PR #1364</span>
            <AllGreenMark />
            <Badge tone="line">指摘 3</Badge>
          </div>
          <div className={styles.pr}>
            <PrIcon />
            <span>PR #1365</span>
            {long ? <Badge tone="warn" title="→ feature/very-long-branch-name-for-the-new-console-parts">→ feature/very-long-branch-name-for-the-new-console-parts</Badge> : <Badge tone="pill">ドラフト</Badge>}
          </div>
        </div>
        <div className={styles.mc}>
          <Switch aria-label="マージ権" />
        </div>
      </div>
    </Box>
  );
}

export const Cards: Story = () => (
  <>
    <Board title="列のカード（地の上）" ground>
      <Card label="列のカード" data-testid="card">
        <div className={styles.inner}>
          <p className={styles.p}>列の中身を置くカード。--card の地で、枠は引かない。角は --card-r（大きな画面では 8px）。</p>
          <PrBox />
        </div>
      </Card>
      <Card shape="top" label="1 列のカード" data-testid="card-top">
        <div className={styles.inner}>
          <p className={styles.p}>1 列の幅では、画面の横いっぱいで上の角だけ 28px 丸める。</p>
        </div>
      </Card>
      <Card label="長い文のカード">
        <div className={styles.inner}>
          <p className={styles.p}>
            とても長い文が入ったカード。サブエージェントの記録の要約を読み込んでいる途中で、den から応答がないまま 30 秒がたったので、もう一度読み直すことを勧める知らせを出す、というような長い文でも、カードの幅で折り返す。
            URL のような切れ目のない字も折り返す: https://github.com/cognitom/den-dev/pull/1364/files#diff-0123456789abcdef0123456789abcdef
          </p>
        </div>
      </Card>
      <Card label="空のカード" data-testid="card-empty">
        <p className={styles.none}>まだ記録がありません</p>
      </Card>
    </Board>
    <Board title="カードの中の囲み">
      <div className={styles.stack}>
        <PrBox />
        <PrBox long />
        <Box padded data-testid="box-review">
          <p className={styles.rvh}>レビュー 2 回目</p>
          <p className={styles.p}>指摘 3 件のうち、2 件を直した。1 件は別の issue に分けた。</p>
        </Box>
        <Box padded>
          <p className={styles.none}>（空の囲み）</p>
        </Box>
      </div>
    </Board>
  </>
);
Cards.storyName = "カード";
