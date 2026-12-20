// アイコン（icons.tsx）の一覧と、記録の頭のタグのアイコン・印。
import type { Story } from "@ladle/react";
import type { ComponentType } from "react";
import * as Icons from "./icons.tsx";
import { AllGreenMark, SubagentMark, TAGS, TagIcon, TagIcons } from "./icons.tsx";
import { Board, Cell, Row } from "./story.tsx";
import styles from "./story.module.css";

/** 名前の終わりが Icon の、引数なしで描けるアイコン。 */
const ICONS = (Object.entries(Icons) as [string, unknown][]).filter((e): e is [string, ComponentType] => e[0].endsWith("Icon") && e[0] !== "TagIcon" && typeof e[1] === "function");

export const IconList: Story = () => (
  <>
    <Board title="アイコン">
      <Row label="線と塗り">
        <div className={styles.icons} data-testid="icons">
          {ICONS.map(([name, Icon]) => (
            <div key={name} className={styles.icon}>
              <Icon />
              <span>{name.replace(/Icon$/, "")}</span>
            </div>
          ))}
          <div className={styles.icon}>
            <Icons.StarIcon filled />
            <span>Star（filled）</span>
          </div>
          <div className={styles.icon}>
            <Icons.FlagIcon filled />
            <span>Flag（filled）</span>
          </div>
        </div>
      </Row>
    </Board>
    <Board title="記録のタグ">
      <Row label="タグ">
        <div className={styles.icons}>
          {TAGS.map((t) => (
            <div key={t} className={styles.icon}>
              <TagIcon tag={t} />
              <span>{t}</span>
            </div>
          ))}
        </div>
      </Row>
      <Row label="並べる">
        <Cell label="1 つ">
          <TagIcons tags={["claude"]} />
        </Cell>
        <Cell label="重さの段">
          <span data-testid="tag-icons">
            <TagIcons tags={["github", "important", "alert", "danger"]} />
          </span>
        </Cell>
        <Cell label="多いとき">
          <TagIcons tags={["den", "github", "talk", "claude", "docker", "shell", "web", "tool"]} />
        </Cell>
        <Cell label="ないとき（出さない）">
          <TagIcons tags={[]} />
        </Cell>
      </Row>
      <Row label="印">
        <Cell label="サブエージェント">
          <SubagentMark />
        </Cell>
        <Cell label="オールグリーン">
          <AllGreenMark />
        </Cell>
      </Row>
    </Board>
  </>
);
IconList.storyName = "アイコン";
