// 記録のタグの絞り込み。「絞り込み すべて ⌄」のボタンと、そのメニュー。
// ホームのタイムラインと、担当の画面の出来事の列の見出しに置く（置くのはそれぞれの画面の issue）。選んだタグは、置く画面が持って保存する。
// メニューは「選択解除」「全選択」、区切りの線、タグの順に並べ、押しても閉じない。タグの一番下に question（質問のカード）を置く。
// 質問のカードはいつも出すので、常に選んだ形で押せない。
import { Button, MenuItem, MenuSection, type Selection } from "react-aria-components";
import { CheckIcon, ChevronIcon, FunnelIcon, QuestionIcon, TAGS, type Tag, TagIcon } from "./icons.tsx";
import { Menu, MenuSeparator } from "./Menu.tsx";
import styles from "./FeedFilter.module.css";

/** 今の絞り込みの名前。全部なら「すべて」、一部なら選んだタグの数、何も選んでいなければ「なし」。 */
export const feedLabel = (tags: readonly Tag[]) => (TAGS.every((t) => tags.includes(t)) ? "すべて" : tags.length ? `タグ ${tags.length}` : "なし");

/** 選んだタグを、TAGS の順にそろえる。 */
const ordered = (tags: Iterable<string>) => {
  const set = new Set(tags);
  return TAGS.filter((t) => set.has(t));
};

export type FeedFilterProps = {
  /** 選んでいるタグ。 */
  tags: readonly Tag[];
  onChange: (tags: Tag[]) => void;
  /** ボタンの id（画面に 1 つだけ置くときに、置く画面が付ける）。 */
  id?: string;
};

export function FeedFilter({ tags, onChange, id }: FeedFilterProps) {
  const name = feedLabel(tags);
  return (
    <Menu
      label="絞り込み"
      surface="head"
      trigger={
        <Button className={styles.pick} id={id} aria-label={`絞り込み（${name}）`}>
          <FunnelIcon />
          <span>{name}</span>
          <span className={styles.chev}>
            <ChevronIcon />
          </span>
        </Button>
      }
    >
      <FeedItems tags={tags} onChange={onChange} />
    </Menu>
  );
}

/** 絞り込みのメニューの項目。「選択解除」「全選択」、区切りの線、タグ、question。担当の画面の 1 列では、人格のメニューのサブメニューに置く。 */
export function FeedItems({ tags, onChange }: { tags: readonly Tag[]; onChange: (tags: Tag[]) => void }) {
  const onSelect = (keys: Selection) => onChange(keys === "all" ? [...TAGS] : ordered([...keys].map(String)));
  return (
    <>
      <MenuSection aria-label="まとめて">
        <MenuItem id="none" className={styles.preset} shouldCloseOnSelect={false} onAction={() => onChange([])}>
          選択解除
        </MenuItem>
        <MenuItem id="all" className={styles.preset} shouldCloseOnSelect={false} onAction={() => onChange([...TAGS])}>
          全選択
        </MenuItem>
      </MenuSection>
      <MenuSeparator />
      <MenuSection aria-label="タグ" selectionMode="multiple" selectedKeys={new Set<string>([...tags, "question"])} onSelectionChange={(keys) => onSelect(keys === "all" ? keys : new Set([...keys].filter((k) => k !== "question")))}>
        {TAGS.map((t) => (
          <MenuItem key={t} id={t} textValue={t} className={styles.tag}>
            <span className={styles.check} aria-hidden="true">
              <CheckIcon />
            </span>
            <span className={styles.ic} data-tag={t}>
              <TagIcon tag={t} />
            </span>
            {t}
          </MenuItem>
        ))}
        <MenuItem id="question" textValue="question" isDisabled className={`${styles.tag} ${styles.question}`}>
          <span className={styles.check} aria-hidden="true">
            <CheckIcon />
          </span>
          <span className={styles.ic}>
            <QuestionIcon />
          </span>
          question
        </MenuItem>
      </MenuSection>
    </>
  );
}
