import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronsUpDown, LogOut, type LucideIcon, Moon, PanelLeftClose, PanelLeftOpen, Sun, UserRound, X } from "lucide-react";

import { cn } from "../../lib/utils";
import type { ProductLink } from "../../navigation/products";
import type { NavLinkComponent, NavSection, SidebarLabels } from "../../navigation/types";
import { BUTTON_ICON_SIZE, Button, buttonVariants } from "../ui/button";
import { DisclosureChevron } from "../ui/disclosure-chevron";
import { FloatingActionMenu } from "../ui/floating-menu";
import { Tooltip } from "../ui/tooltip";
import { useNavDrawer, useSidebarCollapsed } from "./nav-drawer";
import { nextMenuIndex } from "./PageHeader";
import { revealInNav } from "./sidebar-reveal";

/** 閉じた区分に今の画面があることの文（読み上げ名と印のツールチップ。3 製品で同じ。#7788）。 */
const SECTION_CONTAINS_ACTIVE = "現在地を含む";

export interface SidebarProps {
  /** ナビ構成（解決済みラベル）。 */
  sections: NavSection[];
  /** 現在の URL パス（react-router の useLocation().pathname 等）。 */
  currentPath: string;
  /** アプリ名（展開時に 2 行で表示 + ツールチップ）。 */
  title: { line1: string; line2: string; full: string };
  /** 製品の切り替えのリンク（`productLinks`。#7351）。渡すと、製品名がメニューのボタンになる。 */
  products?: ProductLink[];
  /** サイドバー全体の折りたたみ状態とハンドラ（md 以上）。md 未満のドロワーの中では常に展開して描く。 */
  collapsed: boolean;
  onToggleCollapsed: () => void;
  /**
   * セクション単位の折りたたみの保存値とハンドラ。キーの無いセクションは `NavSection.defaultCollapsed`
   * （既定は展開）に従い、見出しを押すと今の開閉の逆を `onSetSectionCollapsed` で保存する（#1563）。
   */
  collapsedSections: Record<string, boolean>;
  onSetSectionCollapsed: (key: string, collapsed: boolean) => void;
  /** ルーター非依存のリンク（react-router Link 等）。 */
  linkComponent: NavLinkComponent;
  labels: SidebarLabels;
  /** 下部のユーザー/ログアウト等のスロット（アプリ側が auth を注入）。 */
  footer?: ReactNode;
}

/**
 * 折りたたみ可能なサイドナビ（参照実装の sideTabBar 構造を踏襲）。
 * ルーター・i18n・auth・状態ストアには依存せず、すべて props で注入する。
 * md 未満では AppShell のドロワーの中に描かれ（#367）、展開した幅・閉じるボタンで描く。
 */
export function Sidebar({
  sections,
  currentPath,
  title,
  products,
  collapsed: collapsedPreference,
  onToggleCollapsed,
  collapsedSections,
  onSetSectionCollapsed,
  linkComponent: Link,
  labels,
  footer,
}: SidebarProps) {
  const nav = useNavDrawer();
  const inDrawer = Boolean(nav?.drawer);
  // ドロワーの中では常に展開する。製品の折りたたみの状態（md 以上の選好）は変えない。
  const collapsed = inDrawer ? false : collapsedPreference;
  const sidebarState = collapsed ? "collapsed" : "expanded";
  const setBrand = nav?.setBrand;
  const closeDrawer = nav?.closeDrawer;

  // ドロワーの外の上端のバーに製品名を出す（ドロワーを閉じている間も製品が分かるように）。
  useLayoutEffect(() => {
    if (inDrawer) setBrand?.({ line1: title.line1, line2: title.line2, full: title.full });
  }, [inDrawer, setBrand, title.line1, title.line2, title.full]);

  // 画面を移ったらドロワーを閉じる（フッターのパスワード変更など、リンク以外からの移動も含む）。
  useEffect(() => {
    if (inDrawer) closeDrawer?.();
  }, [currentPath, inDrawer, closeDrawer]);

  const isActive = (href: string) =>
    currentPath === href || currentPath.startsWith(href + "/");

  // 現在地を含むセクション（無ければ undefined）。
  const activeSection = sections.find((section) => section.items.some((item) => isActive(item.href)));
  const activeSectionKey = activeSection?.key;
  const activeHref = activeSection?.items.find((item) => isActive(item.href))?.href;

  // 別セクションの画面へ移ったら、そのセクションを自動展開して現在地を露出させる。読み込んだ直後（製品の切り替え・
  // 再読み込み）は、利用者が閉じたセクションを開かない（#7517。保存値が無いセクションは開く）。
  const lastSectionKey = useRef<string | undefined>(undefined);
  const activeSectionUnsaved = activeSectionKey !== undefined && collapsedSections[activeSectionKey] === undefined;
  useEffect(() => {
    if (!activeSectionKey) return;
    const moved = lastSectionKey.current !== undefined && lastSectionKey.current !== activeSectionKey;
    lastSectionKey.current = activeSectionKey;
    if (moved || activeSectionUnsaved) onSetSectionCollapsed(activeSectionKey, false);
  }, [activeSectionKey, activeSectionUnsaved, onSetSectionCollapsed]);

  // 現在地と、利用者が開いたセクションを、ナビの見える範囲へ送る（#7590）。画面を開いた・移った・ドロワーを開いた・
  // 折りたたみを切り替えた・セクションを開閉したときだけ動かし、利用者がスクロールした後に戻さない。
  const navRef = useRef<HTMLElement>(null);
  // 利用者が開いて、まだ見せ終わっていないセクション。現在地より先に見せる。画面を開いた直後（最初の画面へ
  // 振り分ける前）に開いたときは、現在地が初めて決まるまで残し、現在地への送りで隠さない（#7636）。
  // 振り分けは操作なしで起きるので、利用者が次の操作（スクロール・リンク・キー）をしたら消す。
  const openedSectionKey = useRef<string | null>(null);
  const located = useRef(false);
  useEffect(() => {
    const clear = (event: Event) => {
      // 開いた区画の中へ Tab で進むのは、見せたままにする。
      if (event instanceof KeyboardEvent && (event.key === "Tab" || event.key === "Shift")) return;
      openedSectionKey.current = null;
    };
    // capture なので、見出しを押したときは、消した後に onClick が入れる。
    const events = ["pointerdown", "click", "wheel", "keydown"] as const;
    events.forEach((name) => window.addEventListener(name, clear, { capture: true, passive: true }));
    return () => events.forEach((name) => window.removeEventListener(name, clear, { capture: true }));
  }, []);
  const drawerClosed = inDrawer && !nav?.open;
  const activeSectionExpanded =
    activeSection && !(collapsedSections[activeSection.key] ?? activeSection.defaultCollapsed ?? false);
  useLayoutEffect(() => {
    const el = navRef.current;
    if (activeHref) located.current = true;
    // 利用者が開いたセクションは、次の effect がセクションごと見せる。
    if (!el || drawerClosed || openedSectionKey.current) return;
    const current = el.querySelector<HTMLElement>('[aria-current="page"]');
    // 閉じたセクションの中にあるときは、開かずに（#7517）印の付いた見出しを見せる。
    const closedRegion = current?.closest("[data-nav-region][inert]");
    const target = closedRegion ? (closedRegion.previousElementSibling as HTMLElement | null) : current;
    return target ? revealInNav(el, target) : undefined;
  }, [activeHref, activeSectionExpanded, collapsed, drawerClosed]);
  useLayoutEffect(() => {
    const key = openedSectionKey.current;
    if (located.current) openedSectionKey.current = null;
    const heading = key && navRef.current?.querySelector<HTMLElement>(`[aria-controls="nav-section-${sectionId(key)}"]`);
    return heading && navRef.current ? revealInNav(navRef.current, heading, true) : undefined;
  }, [collapsedSections]);

  return (
    <aside
      // 常時暗い面（ライトでもダークでも紺。本文とは色で区切り、線は引かない。#6239）。
      data-surface="inverted"
      className={cn(
        "sidebar-shell flex shrink-0 flex-col overflow-hidden bg-surface text-fg-muted",
        inDrawer
          ? "h-full w-[var(--sidebar-width)] max-w-full"
          : cn(
              "h-screen transition-[width] duration-200 ease-out motion-reduce:transition-none",
              collapsed ? "w-[var(--sidebar-width-collapsed)]" : "w-[var(--sidebar-width)]"
            )
      )}
      aria-label={labels.aria}
      data-state={sidebarState}
    >
      <div
        className={cn(
          "flex h-14 shrink-0 items-center border-b border-border",
          collapsed ? "justify-center px-action" : "justify-between px-frame"
        )}
      >
        {products && !collapsed ? (
          <SidebarProductMenu title={title} products={products} collapsed={false} label={labels.switchProduct} />
        ) : (
          <div
            className={cn(
              "sidebar-reveal min-w-0 px-text text-fg",
              collapsed ? "w-0 px-0" : "flex-1"
            )}
            aria-hidden={collapsed}
            title={title.full}
          >
            <SidebarBrand title={title} />
          </div>
        )}
        {inDrawer && nav ? (
          // ドロワーの中では折りたたみの代わりに「閉じる」（Escape・scrim のタップと同じ）。
          // 見える名前は共有の Tooltip（#372。HTML の title は使わない）。
          <Tooltip content={nav.labels.close} placement="bottom">
            <button
              type="button"
              className="inline-flex h-[var(--control-height-lg)] w-[var(--control-height-lg)] shrink-0 cursor-pointer items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
              aria-label={nav.labels.close}
              data-testid="nav-drawer-close"
              data-nav-drawer-close=""
              onClick={nav.closeDrawer}
            >
              <X size={20} aria-hidden />
            </button>
          </Tooltip>
        ) : (
          <Tooltip content={collapsed ? labels.expand : labels.collapse} placement="bottom">
            <button
              type="button"
              className="inline-flex h-[var(--control-height-lg)] w-[var(--control-height-lg)] shrink-0 cursor-pointer items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
              aria-label={collapsed ? labels.expand : labels.collapse}
              aria-expanded={!collapsed}
              onClick={onToggleCollapsed}
            >
              {collapsed ? <PanelLeftOpen size={20} aria-hidden /> : <PanelLeftClose size={20} aria-hidden />}
            </button>
          </Tooltip>
        )}
      </div>
      {products && collapsed ? (
        <div className="shrink-0 px-action pt-frame">
          <SidebarProductMenu title={title} products={products} collapsed label={labels.switchProduct} />
        </div>
      ) : null}
      {/* overflow-anchor: セクションが開閉する間にブラウザが位置を自動で直すと、現在地へ送る計算とぶつかる（#7590）。 */}
      <nav ref={navRef} className={cn("flex-1 overflow-y-auto overflow-x-hidden [overflow-anchor:none] [scrollbar-gutter:stable] py-frame", collapsed ? "space-y-action px-action" : "space-y-block px-frame", inDrawer && "overscroll-contain")}>
        {sections.map((section) => {
          const containsActive = section.items.some((item) => isActive(item.href));
          // セクション開閉は展開幅サイドバーでのみ作用（icon-only 幅は常に全表示）。
          const collapsible = section.collapsible !== false && !collapsed;
          // 保存値が無ければ nav config の既定（defaultCollapsed）に従う（#1563）。
          const sectionExpanded =
            !collapsible || !(collapsedSections[section.key] ?? section.defaultCollapsed ?? false);
          const collapsedWithActive = collapsible && !sectionExpanded && containsActive;
          const regionId = `nav-section-${sectionId(section.key)}`;
          return (
            <div key={section.key}>
              {collapsible ? (
                <button
                  type="button"
                  className="sidebar-reveal flex w-full items-center justify-between gap-action rounded-md px-frame py-text text-xs font-semibold tracking-wide transition-colors hover:bg-surface-hover [--sidebar-reveal-opacity:0.6]"
                  aria-expanded={sectionExpanded}
                  aria-controls={regionId}
                  aria-label={
                    collapsedWithActive
                      ? `${labels.sectionToggleExpand(section.title)}（${SECTION_CONTAINS_ACTIVE}）`
                      : sectionExpanded
                        ? labels.sectionToggleCollapse(section.title)
                        : labels.sectionToggleExpand(section.title)
                  }
                  onClick={() => {
                    openedSectionKey.current = sectionExpanded ? null : section.key;
                    onSetSectionCollapsed(section.key, sectionExpanded);
                  }}
                >
                  <span className="flex min-w-0 items-center gap-action">
                    <span className="truncate">{section.title}</span>
                    {collapsedWithActive ? (
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-sidebar-indicator forced-colors:bg-[Highlight]"
                        aria-hidden
                        title={SECTION_CONTAINS_ACTIVE}
                      />
                    ) : null}
                  </span>
                  <DisclosureChevron expanded={sectionExpanded} size={14} />
                </button>
              ) : (
                <div
                  className={cn(
                    "sidebar-reveal px-frame py-text text-xs font-semibold tracking-wide [--sidebar-reveal-opacity:0.6]",
                    collapsed && "sr-only"
                  )}
                >
                  {section.title}
                </div>
              )}
              <div
                id={regionId}
                data-nav-region=""
                className={cn(
                  "grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none",
                  sectionExpanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
                )}
                inert={sectionExpanded ? undefined : true}
              >
                <ul
                  className={cn(
                    "min-h-0 space-y-text overflow-hidden",
                    collapsed ? "pt-0" : "pt-text",
                    !sectionExpanded && "invisible"
                  )}
                >
                  {section.items.map((item) => {
                    const active = isActive(item.href);
                    const Icon = item.icon;
                    const fullLabel = item.label;
                    const displayLabel = item.sidebarLabel ?? item.label;
                    const ariaLabel =
                      collapsed || displayLabel !== fullLabel ? fullLabel : undefined;
                    const rowProps = {
                      className: navRowClass(collapsed, active),
                      "aria-label": ariaLabel,
                      title: collapsed ? undefined : fullLabel,
                    };
                    const row = <NavRowContent icon={Icon} label={displayLabel} collapsed={collapsed} active={active} />;
                    return (
                      <li key={item.href}>
                        <SidebarTooltip label={fullLabel} enabled={collapsed}>
                          {item.external ? (
                            <a href={item.href} {...rowProps}>{row}</a>
                          ) : (
                            <Link to={item.href} {...rowProps} aria-current={active ? "page" : undefined}>{row}</Link>
                          )}
                        </SidebarTooltip>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>
          );
        })}
      </nav>
      {footer ? (
        <div className={cn("border-t border-border py-frame", collapsed ? "px-action" : "px-frame")}>
          {footer}
        </div>
      ) : null}
    </aside>
  );
}

/** 製品名の 2 行。 */
function SidebarBrand({ title }: { title: SidebarProps["title"] }) {
  return (
    <>
      {/* 見出しは 14px。16px にすると長いブランド名が折りたたみボタンに重なる。
          truncate は行の高さで切り取るため、行の高さは Noto Sans JP の字面（約 1.45em）以上にし、
          g / y の下端を切らない（#658）。 */}
      <span className="block truncate whitespace-nowrap text-sm font-semibold leading-6">{title.line1}</span>
      {/* 2 行をつないだ文字（読み上げ・aria-label との照合）で語をくっつけない。 */}{" "}
      <span className="block truncate whitespace-nowrap text-xs font-semibold leading-5 text-fg-muted">{title.line2}</span>
    </>
  );
}

/**
 * 製品の切り替え（#7351。WAI-ARIA Menu Button）。項目は通常のリンクで、ほかの製品へはページごと移る。
 * 未保存の編集の確認は、リンクの click を受ける離脱のガード（`useUnsavedChangesGuard`）が出す。
 */
function SidebarProductMenu({
  title,
  products,
  collapsed,
  label = "製品を切り替え",
}: {
  title: SidebarProps["title"];
  products: ProductLink[];
  collapsed: boolean;
  label?: string;
}) {
  const menu = useSidebarMenu();
  const accessibleName = `${title.full} ${label}`;
  return (
    // eslint-disable-next-line design-system/spacing -- 製品名のボタンの文字を、下の項目の左端にそろえる。
    <div ref={menu.rootRef} className={cn("min-w-0", !collapsed && "-ml-1 flex-1")}>
      <SidebarTooltip label={label} enabled={collapsed}>
        <button
          {...menu.triggerProps}
          aria-label={accessibleName}
          title={collapsed ? undefined : title.full}
          className={
            collapsed
              ? navRowClass(true, false)
              : "flex w-full min-w-0 cursor-pointer items-center gap-text rounded-md px-action text-left text-fg transition-colors hover:bg-surface-hover aria-expanded:bg-surface-hover"
          }
          data-testid="sidebar-product"
        >
          {collapsed ? null : (
            <span className="min-w-0 flex-1">
              <SidebarBrand title={title} />
            </span>
          )}
          <ChevronsUpDown className="shrink-0 text-fg-muted" size={16} aria-hidden data-icon-align-skip="" />
        </button>
      </SidebarTooltip>
      {menu.open ? (
        <FloatingActionMenu {...menu.menuProps} align="start" ariaLabel={label} className="min-w-56 gap-text">
          {products.map((product) => {
            const itemProps = {
              role: "menuitem",
              className: cn(buttonVariants({ variant: "ghost" }), "w-full justify-start px-action no-underline"),
              onClick: menu.closeAndRestoreFocus,
            };
            const content = (
              <>
                <Check size={BUTTON_ICON_SIZE} aria-hidden className={product.current ? undefined : "invisible"} />
                <span>{product.label}</span>
              </>
            );
            // 今の製品は、開いている画面のまま閉じるだけ。リンクにすると、離脱のガードが未保存の編集の確認を出す。
            return product.current ? (
              <button key={product.id} type="button" aria-current="true" {...itemProps}>
                {content}
              </button>
            ) : (
              <a key={product.id} href={product.href} {...itemProps}>
                {content}
              </a>
            );
          })}
        </FloatingActionMenu>
      ) : null}
    </div>
  );
}

/**
 * ナビ行（リンク・フッターの行アクション共通）。高さは `--nav-item-height`（32px。タッチ端末は 44px）。
 * 現在地は濃い塗り + 左バーで示す（暗い面の上で現在地がはっきり見えるように。#6239）。
 */
function navRowClass(collapsed: boolean, active: boolean) {
  return cn(
    "relative flex h-[var(--nav-item-height)] min-h-[var(--nav-item-height)] w-full items-center overflow-hidden rounded-md text-sm transition-colors",
    // フォーカスリングは base.css の :focus-visible（コントラスト優先設定で太くなる）に任せる
    collapsed ? "justify-center px-0" : "gap-action px-frame text-left",
    active
      ? "bg-accent-emphasis text-fg-on-accent forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:forced-color-adjust-none"
      : "cursor-pointer hover:bg-surface-hover hover:text-fg forced-colors:hover:bg-[Highlight] forced-colors:hover:text-[HighlightText]"
  );
}

function NavRowContent({ icon: Icon, label, collapsed, active }: { icon: LucideIcon; label: string; collapsed: boolean; active: boolean }) {
  return (
    <>
      {/* 左アクセントバー: 現在地を背景色だけに頼らず位置でも示す（color-not-only）。 */}
      {active ? <span className="absolute left-0 top-1/2 h-4 w-1 -translate-y-1/2 rounded-r-full bg-fg" aria-hidden /> : null}
      <Icon className="shrink-0" size={16} aria-hidden />
      {/* 行の高さは字面より高くする（leading-5 では「HuggingFace」の g の下端が切れた。#658）。 */}
      <span className={cn("sidebar-reveal min-w-0 truncate whitespace-nowrap leading-6", collapsed && "w-0")} aria-hidden={collapsed}>
        {label}
      </span>
    </>
  );
}

/** フッターの行アクション（パスワード変更など）。ナビ行と同じ見た目で、`active` は現在地（`aria-current="page"`）。 */
export interface SidebarFooterAction {
  id: string;
  /** 翻訳済みラベル。折りたたみ時はツールチップと読み上げ名になる。 */
  label: string;
  icon: LucideIcon;
  onClick: () => void;
  active?: boolean;
}

/**
 * 利用者のメニューの「アカウント」の項目（#1873・#4724）。
 * `href` は製品の base を含む URL（`useHref`）、`onNavigate` はクライアント側の移動（修飾キーなしの左クリック）。
 */
export interface SidebarAccountLink {
  href: string;
  /** メニューの項目の文言（翻訳済み。例「アカウント」）。 */
  label: string;
  /** 今開いている画面か（欄とメニューの項目の `aria-current="page"` と、欄の強調）。 */
  active?: boolean;
  onNavigate?: () => void;
}

/**
 * サイドバー下部のアカウント領域。上から「ユーザー（name があるとき）→ notice → actions → テーマ切替」。
 * ユーザーの欄（アイコン・名前・ロール）を押すと、上に「アカウント」「ログアウト」のメニューを開く（#4724）。
 * ログアウトの操作はメニューの中だけに置くので、`onLogout` は `name` と一緒に渡す。
 * Sidebar の `footer` スロットに渡す。ラベルは翻訳済み文字列で上書きする。
 * - 認証の無いアプリ（Agent 等）は `name` を省き、テーマ切替だけを置ける。
 * - `notice` はモード表示（ローカル DEBUG など）。ログアウトを出さない場合は `onLogout` を省く。
 *   折りたたみ時の表示はアプリ側で `useSidebarCollapsed(collapsed)` の値を見て切り替える（ドロワーの中では展開）。
 */
export function SidebarAccountFooter({
  name,
  roles,
  rolesLabel,
  collapsed: collapsedPreference,
  theme = "light",
  onToggleTheme,
  onLogout,
  actions = [],
  notice,
  account,
  labels = { logout: "ログアウト", switchToLight: "ライトテーマに切り替え", switchToDark: "ダークテーマに切り替え" },
}: {
  name?: string;
  /** 2 行目に出すロール（翻訳済みの表示名）。 */
  roles?: string;
  /** ロールの行の全文（「ロール: …」など）。title と読み上げに使い、見える行は `roles` のまま。 */
  rolesLabel?: string;
  collapsed: boolean;
  /** 現在適用中のテーマ（system 設定の場合は解決後の値）。`onToggleTheme` と一緒に渡す。 */
  theme?: "light" | "dark";
  onToggleTheme?: () => void;
  onLogout?: () => void;
  actions?: SidebarFooterAction[];
  notice?: ReactNode;
  account?: SidebarAccountLink;
  /** `accountMenu` は利用者のメニューの読み上げ名の先頭（翻訳済み。例「アカウントのメニュー」）。 */
  labels?: { logout: string; switchToLight: string; switchToDark: string; accountMenu?: string };
}) {
  // ドロワーの中（md 未満）では常に展開して描く。
  const collapsed = useSidebarCollapsed(collapsedPreference);
  const themeLabel = theme === "dark" ? labels.switchToLight : labels.switchToDark;
  return (
    // grid の列は minmax(0, 1fr)（grid-cols-1）。暗黙の auto の列は項目の最小幅（nowrap の名前の全幅）まで広がり、
    // 名前の行がサイドバーの右端からはみ出して省略記号の出ないまま切り取られていた（#1644）。
    <div className="grid grid-cols-1 gap-text">
      {name && (account || onLogout) ? (
        <SidebarAccountMenu
          name={name}
          roles={roles}
          rolesLabel={rolesLabel}
          collapsed={collapsed}
          account={account}
          onLogout={onLogout}
          logoutLabel={labels.logout}
          menuLabel={labels.accountMenu}
        />
      ) : null}
      {name && !collapsed && !account && !onLogout ? (
        <div className="flex min-h-11 min-w-0 items-center gap-action px-frame py-text" data-testid="sidebar-account">
          <SidebarAccountIdentity name={name} roles={roles} rolesLabel={rolesLabel} active={false} />
        </div>
      ) : null}
      {notice}
      {actions.map((action) => (
        <SidebarTooltip key={action.id} label={action.label} enabled={collapsed}>
          <button
            type="button"
            onClick={action.onClick}
            aria-current={action.active ? "page" : undefined}
            aria-label={collapsed ? action.label : undefined}
            className={navRowClass(collapsed, Boolean(action.active))}
          >
            <NavRowContent icon={action.icon} label={action.label} collapsed={collapsed} active={Boolean(action.active)} />
          </button>
        </SidebarTooltip>
      ))}
      {onToggleTheme ? (
        <SidebarTooltip label={themeLabel} enabled={collapsed}>
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={collapsed ? themeLabel : undefined}
            className={navRowClass(collapsed, false)}
          >
            <NavRowContent icon={theme === "dark" ? Sun : Moon} label={themeLabel} collapsed={collapsed} active={false} />
          </button>
        </SidebarTooltip>
      ) : null}
    </div>
  );
}

/**
 * サイドバーのメニューのボタン（WAI-ARIA Menu Button。製品の切り替え・利用者の欄）。開くと先頭の項目へフォーカスし、
 * ↓ ↑ Home End で移動する。Escape・外側のクリック・Tab で閉じ、ボタンへ戻す。メニューは body へ Portal で描くが、
 * React のイベントはドロワー（AppShell）へ伝わる。Escape はメニューだけを閉じるよう伝播を止め、Tab はドロワーの
 * フォーカスの閉じ込めに任せ、リンクの click はドロワーを閉じる。
 */
function useSidebarMenu() {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const items = () => Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);

  useEffect(() => {
    if (!open) return;
    items()[0]?.focus({ preventScroll: true });
    const closeOnOutside = (event: globalThis.MouseEvent) => {
      const target = event.target as Node;
      // メニューは body へ Portal で描くため、トリガー側（rootRef）とメニューの両方を内側として扱う。
      if (!rootRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("mousedown", closeOnOutside);
    return () => document.removeEventListener("mousedown", closeOnOutside);
  }, [open]);

  const closeAndRestoreFocus = () => {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  };

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeAndRestoreFocus();
      return;
    }
    if (event.key === "Tab") {
      // メニューは body の末尾にあるため、ボタンへ戻してから既定の Tab を進める。Shift+Tab はボタンで止める。
      if (event.shiftKey) event.preventDefault();
      closeAndRestoreFocus();
      return;
    }
    // ネイティブのリンクは Space で押されないが、menuitem は Enter と Space の両方で押せる。
    if (event.key === " " && document.activeElement instanceof HTMLAnchorElement) {
      event.preventDefault();
      document.activeElement.click();
      return;
    }
    const list = items();
    const next = nextMenuIndex(event.key, list.indexOf(document.activeElement as HTMLElement), list.length);
    if (next === null) return;
    event.preventDefault();
    list[next]?.focus({ preventScroll: true });
  };

  return {
    open,
    rootRef,
    closeAndRestoreFocus,
    triggerProps: {
      ref: triggerRef,
      type: "button",
      "aria-haspopup": "menu",
      "aria-expanded": open,
      "aria-controls": open ? menuId : undefined,
      onClick: () => setOpen((current) => !current),
    } as const,
    menuProps: { id: menuId, open, triggerRef, menuRef, onKeyDown: onMenuKeyDown },
  };
}

/** 利用者の欄とメニュー（#4724）。開閉とキーの操作は `useSidebarMenu`。 */
function SidebarAccountMenu({
  name,
  roles,
  rolesLabel,
  collapsed,
  account,
  onLogout,
  logoutLabel,
  menuLabel,
}: {
  name: string;
  roles?: string;
  rolesLabel?: string;
  collapsed: boolean;
  account?: SidebarAccountLink;
  onLogout?: () => void;
  logoutLabel: string;
  menuLabel?: string;
}) {
  const menu = useSidebarMenu();
  const active = Boolean(account?.active);
  const accessibleName = [menuLabel, name].filter(Boolean).join(" ");

  return (
    <div ref={menu.rootRef} className="min-w-0">
      <SidebarTooltip label={accessibleName} enabled={collapsed}>
        <button
          {...menu.triggerProps}
          aria-current={active ? "page" : undefined}
          aria-label={collapsed ? accessibleName : [accessibleName, roles].filter(Boolean).join(" ")}
          // 展開時は上下の余白で 2 行の欄を 44px 以上にする。現在地は塗り + 左バー。
          className={cn(navRowClass(collapsed, active), !collapsed && "h-auto py-text", !active && "aria-expanded:bg-surface-hover")}
          // 開いている間の灰色の面の上でも、ロールの行のコントラストを保つ（README §6）。
          data-surface-tint={menu.open && !active ? "neutral" : undefined}
          data-testid="sidebar-account"
        >
          {collapsed ? (
            <NavRowContent icon={UserRound} label={name} collapsed active={active} />
          ) : (
            <>
              {active ? <span className="absolute left-0 top-1/2 h-5 w-1 -translate-y-1/2 rounded-r-full bg-fg" aria-hidden /> : null}
              <SidebarAccountIdentity name={name} roles={roles} rolesLabel={rolesLabel} active={active} />
            </>
          )}
        </button>
      </SidebarTooltip>
      {menu.open ? (
        <FloatingActionMenu {...menu.menuProps} align="start" ariaLabel={accessibleName} className="min-w-56 gap-text">
          {account ? (
            <a
              href={account.href}
              role="menuitem"
              aria-current={active ? "page" : undefined}
              className={cn(buttonVariants({ variant: "ghost" }), "w-full justify-start no-underline")}
              onClick={(event) => {
                menu.closeAndRestoreFocus();
                followAccountLink(event, account);
              }}
            >
              <UserRound size={BUTTON_ICON_SIZE} aria-hidden />
              <span>{account.label}</span>
            </a>
          ) : null}
          {onLogout ? (
            <Button
              variant="ghost"
              role="menuitem"
              icon={LogOut}
              className="w-full justify-start"
              onClick={() => {
                menu.closeAndRestoreFocus();
                onLogout();
              }}
            >
              <span>{logoutLabel}</span>
            </Button>
          ) : null}
        </FloatingActionMenu>
      ) : null}
    </div>
  );
}

function isPlainClick(event: MouseEvent) {
  return event.button === 0 && !event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey;
}

/** 修飾キーなしの左クリックだけをクライアント側の移動にする（新しいタブ・ウィンドウで開く操作は既定のまま）。 */
function followAccountLink(event: MouseEvent<HTMLAnchorElement>, account: SidebarAccountLink) {
  if (!account.onNavigate) return;
  if (event.defaultPrevented || !isPlainClick(event)) return;
  event.preventDefault();
  account.onNavigate();
}

/**
 * アカウントの欄の中身（アイコン・名前・ロール）。
 * 1 行目は名前、2 行目は補足（ロール）。各行は 1 行で省略記号で切り、高さを変えない（#1644）。
 * 全文は各行の title（Tooltip はフォーカスできるトリガー用。README §4「Tooltip」）。DOM の文字は省略しないので、
 * 読み上げは常に全文になる。truncate は行の高さで切り取るため、行の高さは字面（約 1.45em）以上にする（名前 14px は
 * leading-6 = 21px、ロール 12px は leading-5 = 17.5px。#658）。リンクの欄は上下 4px の余白で 45.5px（修正前の 50px より低い）。
 * 現在地（アカウントの画面を開いている）のときは、塗りの上の文字の色にする。
 */
function SidebarAccountIdentity({
  name,
  roles,
  rolesLabel,
  active,
}: {
  name: string;
  roles?: string;
  rolesLabel?: string;
  active: boolean;
}) {
  return (
    <>
      {/* 利用者のアイコンは名前と役割の 2 行のまとまりの中央に置く（ナビの行のアイコン。文字の 1 行目にそろえる規則の例外。#2371）。 */}
      <UserRound className="shrink-0" size={20} aria-hidden data-icon-align-skip="" />
      <div className="min-w-0 flex-1">
        <div className={cn("truncate whitespace-nowrap text-sm font-medium leading-6", active ? "text-fg-on-accent forced-colors:text-[HighlightText]" : "text-fg")} title={name}>
          {name}
        </div>
        {roles ? (
          <div
            // 強制カラーの現在地は Highlight の地（forced-color-adjust: none が子に継がれる）。文字は HighlightText にする。
            className={cn("truncate whitespace-nowrap text-xs leading-5", active ? "text-fg-on-accent forced-colors:text-[HighlightText]" : "text-fg-secondary")}
            title={rolesLabel ?? roles}
          >
            {rolesLabel ? (
              <>
                {/* 読み上げは「ロール: …」の全文、見える行は表示名だけ。 */}
                <span className="sr-only">{rolesLabel}</span>
                <span aria-hidden>{roles}</span>
              </>
            ) : (
              roles
            )}
          </div>
        ) : null}
      </div>
    </>
  );
}

/** キー文字列を DOM id 用の安全な slug に変換する。 */
function sectionId(key: string): string {
  return key.replace(/[^a-zA-Z0-9]+/g, "-");
}

/**
 * icon-only 幅のサイドバー項目に表示するツールチップ。
 * サイドバーは横方向 overflow-hidden のため、右側へ出すラベルが clip される。
 * これを避けるため portal で document.body へ描画し、fixed 配置で trigger の右に出す。
 * 視覚補助のため `aria-hidden`（読み上げは trigger の `aria-label` が担う）。
 * hover とキーボード focus の双方で表示する（hover 依存にしない）。
 */
function SidebarTooltip({
  label,
  enabled,
  children,
}: {
  label: string;
  enabled: boolean;
  children: ReactNode;
}) {
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);

  if (!enabled) {
    return <>{children}</>;
  }

  function show(target: HTMLElement) {
    const rect = target.getBoundingClientRect();
    setCoords({ top: rect.top + rect.height / 2, left: rect.right + 10 });
  }

  function hide() {
    setCoords(null);
  }

  return (
    <span
      className="block"
      onMouseEnter={(event) => show(event.currentTarget)}
      onMouseLeave={hide}
      onFocus={(event) => show(event.currentTarget)}
      onBlur={hide}
    >
      {children}
      {coords
        ? createPortal(
            <div
              role="tooltip"
              aria-hidden
              data-surface="inverted"
              // 枠・余白・強制カラーは共有の Tooltip と同じ（共有の Tooltip は上下にしか出せないため右に出すこの部品が残る）。
              // 重なり順は --z-popover のまま。本文の固定の PageHeader（--z-sticky）は AppShell の fixed の外枠の積み重ねの中に
              // 閉じるので、body に出したこの吹き出しが上になる（e2e の sidebar-accordion で確かめる）。
              className="pointer-events-none fixed z-[var(--z-popover)] max-w-[16rem] -translate-y-1/2 truncate whitespace-nowrap rounded-md border border-border bg-surface-overlay px-action py-text text-xs font-medium text-fg shadow-[var(--shadow-popover)] forced-colors:border-[CanvasText]"
              style={{ top: coords.top, left: coords.left }}
            >
              {label}
            </div>,
            document.body
          )
        : null}
    </span>
  );
}
