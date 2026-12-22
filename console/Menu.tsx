// メニュー。ボタンで開くもの（Menu）と、吹き出しなどを長押しで開くもの（LongPressMenu）。React Aria の Menu と Popover に、コンソールの見た目を付ける。
// 開け閉め、矢印のキーで項目を移ること、外を押したときと Esc で閉じること、閉じたら開いた所にフォーカスを戻すことは React Aria に任せる。
// 長押しは React Aria の長押し（useLongPress）に任せる。長押しで開いた後に指を離して来る押下と click は、React Aria が捨てる。
import { type MouseEvent, type PointerEvent, type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import { mergeProps, useLongPress, usePress } from "react-aria";
import {
  Menu as AriaMenu,
  MenuItem as AriaMenuItem,
  type MenuItemProps as AriaMenuItemProps,
  type MenuProps as AriaMenuProps,
  MenuTrigger,
  Popover,
  type PopoverProps,
  type Placement,
  Separator,
  SubmenuTrigger,
} from "react-aria-components";
import { CheckIcon } from "./icons.tsx";
import styles from "./Menu.module.css";

type ListProps = Omit<AriaMenuProps<object>, "className" | "aria-label" | "children"> & {
  /** 読み上げの名前。 */
  label: string;
  children: ReactNode;
};

/**
 * 項目を並べる面。Popover の中に置く。部品の一覧（Ladle）では、開いた形をその場に置いて見せる。
 * 選ぶメニューを開くと、React Aria が選んだ項目にフォーカスを置き、面がスクロールする（レポートの月など）ときはそこまで送る。
 */
export function MenuList({ label, children, ...props }: ListProps) {
  return (
    <AriaMenu {...props} aria-label={label} className={styles.menu}>
      {children}
    </AriaMenu>
  );
}

/** 開いたメニューの面の見た目（--float の地、--line の枠、角 10）。部品の一覧で、開いた形を Popover の外に置くときに使う。 */
export const menuSurface = styles.popover;

/**
 * メニューの面の形。plain はふつうの面、head は見出しのバーのボタンから開くメニュー（幅 224px 以上、内側 6px、角 16、項目の間 4px、ボタンから 6px）。
 * persona は担当の列の名前から開く人格のメニュー（幅 204px 以上、項目の字 15px、ボタンから 8px）。
 * more はリポジトリの画面の見出しのバーの「⋯」から開くメニュー（幅 200px 以上、項目の字 15px、ボタンから 8px）。
 */
/**
 * plain はふつうの面、head は見出しのバーのボタンから、persona は担当の列の名前から、flag は担当の列の吹き出しの長押しから、more は「⋯」から開くメニュー。
 * month はレポートの画面の月の絞り込みから開くメニュー（幅 224px 以上、内側 6px、角 16、項目の間 2px、項目の字 15px、ボタンから 6px）。
 */
export type MenuSurface = "plain" | "head" | "persona" | "flag" | "more" | "month";
const OFFSET: Record<MenuSurface, number> = { plain: 4, head: 6, flag: 6, persona: 8, more: 8, month: 6 };
/**
 * 右端のボタン（「⋯」と月の絞り込み）から開く面。画面の端から離す分（既定は 12px）をなくす。
 * 1 列ではボタンが画面の右端から 8px の所にあるので、面の右端をボタンの右端にそろえる（列を並べる幅では、ボタンが列の右端にあり、画面の端に届かないので変わらない）
 */
const AT_EDGE: ReadonlySet<MenuSurface> = new Set(["more", "month"]);

/**
 * メニューを浮かべる面。開いた所から 4px 離して置く。置き場所（body）、外を押したときに閉じること、ダイアログの中で開いたときの扱いは React Aria に任せる。
 * React Aria は開いた所を画面の座標（大きな画面では html の zoom で縮めた後の大きさ。tokens.css の den-large）で測り、その値を px のまま top・left に書く。
 * html の zoom の中に置くとその px がもう一度縮んで開いた所からずれるので、Popover の要素（.place）で zoom を打ち消し、面の中身だけを --z で縮める（.place .popover）。
 */
function MenuPopover({ children, surface = "plain", gap, ...props }: Omit<PopoverProps, "className" | "style" | "offset" | "children"> & { children: ReactNode; surface?: MenuSurface; gap?: number }) {
  // Popover の要素は画面の座標なので、離す 4px（見出しのメニューと吹き出しは 6px、名前と「⋯」は 8px。コンソールの px）も縮めた大きさで渡す
  const z = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--z")) || 1;
  return (
    <Popover {...props} offset={(gap ?? OFFSET[surface]) * z} containerPadding={AT_EDGE.has(surface) ? 0 : undefined} className={styles.place}>
      <div className={surface === "plain" ? styles.popover : `${styles.popover} ${styles[surface]}`}>{children}</div>
    </Popover>
  );
}

export type MenuProps = ListProps & {
  /** 開くボタン。React Aria の Button（Button.tsx）を渡す。 */
  trigger: ReactElement;
  /** ボタンに対してどこに開くか。既定はボタンの下で、右端をそろえる。 */
  placement?: Placement;
  /** 面の形。head は見出しのバーのボタンから開くメニュー（絞り込み）。 */
  surface?: MenuSurface;
  /** 開いた・閉じた（開いたときに中身を読むなど）。 */
  onOpenChange?: (open: boolean) => void;
};

/** ボタンで開くメニュー。項目を押したら閉じる。 */
export function Menu({ trigger, placement = "bottom end", surface, onOpenChange, ...props }: MenuProps) {
  return (
    <MenuTrigger onOpenChange={onOpenChange}>
      {trigger}
      <MenuPopover placement={placement} surface={surface}>
        <MenuList {...props} />
      </MenuPopover>
    </MenuTrigger>
  );
}

export type SubmenuProps = ListProps & {
  /** サブメニューを開く項目（MenuItem）。 */
  item: ReactElement;
};

/**
 * メニューの中のサブメニュー（人格のメニューの「近日の記録」「モデル」「絞り込み」）。開く項目の右に、1 つ目の項目を開く項目と同じ高さにそろえて出す。
 * 右に収まらなければ左に、下に収まらなければ上にずらすのは React Aria に任せる。項目を押すとメニューごと閉じる。
 */
export function Submenu({ item, ...props }: SubmenuProps) {
  // 面の内側の 4px と枠の 1px だけ上へずらし、1 つ目の項目を開く項目にそろえる
  const z = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--z")) || 1;
  return (
    <SubmenuTrigger>
      {item}
      <MenuPopover placement="end top" gap={0} crossOffset={-5 * z}>
        <MenuList {...props} />
      </MenuPopover>
    </SubmenuTrigger>
  );
}

export type LongPressMenuProps = ListProps & {
  /** 長押しで開く所の中身（吹き出しなど）。 */
  target: ReactNode;
  /** 長押しでなく、ふつうに押したとき（吹き出しなら記録の詳細を開く）。長押しで開いたときは呼ばない。 */
  onPress?: () => void;
  /** メニューを開けない（要約がまだない吹き出しなど）。ふつうに押すのは受ける。 */
  isDisabled?: boolean;
  className?: string;
  /** 長押しで開く所の名前（読み上げ）。 */
  targetLabel?: string;
  placement?: Placement;
  /** 面の形（Menu の surface）。 */
  surface?: MenuSurface;
  /**
   * 開く直前に呼ぶ（target を渡す）。開くメニューが見えるように、流れをスクロールするなど。返した関数は閉じたときに呼ぶ。
   */
  onOpening?: (target: HTMLElement) => (() => void) | void;
};

/**
 * 長押しで開くメニュー。触れて（マウスなら左のボタン）500ms 離さずにいたら、target の下に開く。動いたり指がブラウザに取られたり（スクロール）したら、やめる。
 * 右クリックと、キーのメニューキー（Shift+F10）でも開く（指の長押しでブラウザが出す contextmenu では開かない）。開いている間は target に data-open を付ける（後ろの吹き出しより手前に出すなど）。
 */
export function LongPressMenu({ target, onPress, isDisabled = false, className, targetLabel, placement = "bottom start", surface, onOpening, ...props }: LongPressMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpenState] = useState(false);
  const undo = useRef<(() => void) | void>(undefined);
  // 開いているか。描いた時点の open でなく今の値を見る（長押しと contextmenu が重なっても、開くときにすることを 1 回だけにする）
  const opened = useRef(false);
  const setOpen = (on: boolean) => {
    if (on === opened.current) return;
    opened.current = on;
    if (on && ref.current) undo.current = onOpening?.(ref.current);
    // 開いたら触れている印を外す（長押しで開いた後に離すと、pointerup はメニューの下敷きに落ちて target に届かない）
    if (on) setPressed(false);
    if (!on) {
      undo.current?.();
      undo.current = undefined;
    }
    setOpenState(on);
  };
  // 開いたまま消えたら、開くときにしたこと（足した余白など）を戻す
  useEffect(() => () => undo.current?.(), []);
  const { longPressProps } = useLongPress({ isDisabled, onLongPress: () => setOpen(true), accessibilityDescription: "長押しでメニューを開きます" });
  const { pressProps } = usePress({ onPress, isDisabled: !onPress });
  // 指で触れている間か。Android の Chrome は、指の長押しの 400ms ほどで（useLongPress の 500ms より先に）contextmenu を出す。
  // そこで開くと、500ms より前に離したときに useLongPress が押すのを取り消さず、onPress も起きる。指のときの contextmenu はブラウザのメニューを止めるだけにし、開くのは useLongPress に任せる
  const touching = useRef(false);
  // 触れている間（マウスなら左のボタンを押している間）。target に data-pressed を付ける（長押しの間に地を塗るなど）
  const [pressed, setPressed] = useState(false);
  const onPointer = (e: PointerEvent<HTMLDivElement>) => {
    touching.current = e.type === "pointerdown" && e.pointerType === "touch";
    setPressed(!isDisabled && e.type === "pointerdown" && e.button === 0);
  };
  const onContextMenu = (e: MouseEvent<HTMLDivElement>) => {
    if (isDisabled) return;
    e.preventDefault();
    if (!touching.current) setOpen(true);
  };
  const { onClose } = props;
  return (
    <>
      <div
        {...mergeProps(pressProps, longPressProps, { onContextMenu, onPointerDown: onPointer, onPointerUp: onPointer, onPointerCancel: onPointer, onPointerLeave: onPointer })}
        ref={ref}
        className={className ? `${styles.target} ${className}` : styles.target}
        role={onPress ? "button" : undefined}
        tabIndex={onPress || !isDisabled ? 0 : undefined}
        aria-label={targetLabel}
        aria-haspopup={isDisabled ? undefined : "menu"}
        aria-expanded={isDisabled ? undefined : open}
        data-open={open || undefined}
        data-pressed={pressed || undefined}
      >
        {target}
      </div>
      <MenuPopover triggerRef={ref} isOpen={open} onOpenChange={setOpen} placement={placement} surface={surface}>
        <MenuList
          autoFocus="first"
          {...props}
          onClose={() => {
            setOpen(false);
            onClose?.();
          }}
        />
      </MenuPopover>
    </>
  );
}

export type MenuItemProps = Omit<AriaMenuItemProps, "className" | "children"> & { children: ReactNode };

/**
 * メニューの項目。メニューが選ぶもの（selectionMode）なら、右端に選んだ印（字の色の ✓）を置く。
 * 選んだ項目も地・字の色・太さはほかの項目と同じで、印だけで示す。
 */
export function MenuItem({ children, ...props }: MenuItemProps) {
  return (
    <AriaMenuItem textValue={typeof children === "string" ? children : undefined} {...props} className={styles.item}>
      {({ selectionMode }) => (
        <>
          {children}
          {selectionMode === "none" ? null : <MenuCheck />}
        </>
      )}
    </AriaMenuItem>
  );
}

/** 選ぶメニューの右端の選んだ印（字の色の ✓）。選んでいない項目では隠し、幅はとっておく。React Aria の MenuItem を直に使う項目（絞り込みのタグ）にも置く。 */
export function MenuCheck() {
  return (
    <span className={styles.check} aria-hidden="true">
      <CheckIcon />
    </span>
  );
}

/** 項目の間の区切りの線。 */
export function MenuSeparator() {
  return <Separator className={styles.sep} />;
}
