import { Banner, Button, displayFileTimestamp, useDownloadsAllowed } from "@production-ready/ui";
import { Download } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";

import { downloadBlob } from "@/components/evaluation/EvaluationSetEditor";
import {
  axisTicks,
  fitText,
  fullNumber,
  shareText,
  textWidth,
  tickLabels,
  type ChartData,
} from "@/lib/answer-chart";
import { chartPng } from "@/lib/chart-image";
import { t } from "@/lib/i18n";

/**
 * 回答のグラフ（縦棒・横棒・折れ線・円。#7267）。すぐ下の表の値を SVG で描く（外部の部品を使わない）。色は
 * `--color-chart-*` をこの順に使い、色だけで区別しない: 棒は模様、折れ線は印の形と線の種類、円は番号を併せる
 * （1.4.1・1.4.11）。値の読み上げとコピーは表が持つので、グラフは 1 つの画像として名前だけを伝える（1.1.1）。
 * 見出しの行の右の操作で、見出し・凡例とグラフを PNG で保存できる（#7298。形は結果の表の CSV と同じ）。
 */

const PLOT_HEIGHT = 220;
const LINE_HEIGHT = 16;
const MAX_BAR = 24;
const COLORS = [1, 2, 3, 4, 5, 6, 7, 8].map((index) => `var(--color-chart-${index})`);
const DASHES = [undefined, "8 4", "2 4", "10 3 2 3", "4 2"];
/** 系列ごとの模様（面の色の線を重ねる。1 つ目は塗りだけ）。 */
const TEXTURES = ["", "M0 8L8 0M-2 2L2 -2M6 10L10 6", "M2 4H5", "M0 4H8", "M0 0L8 8M-2 6L2 10M6 -2L10 2"];
/** 系列ごとの印の形（中心が 0,0）。 */
const MARKERS = ["M-4 0A4 4 0 1 0 4 0A4 4 0 1 0 -4 0Z", "M-4 -4H4V4H-4Z", "M0 -5L5 4H-5Z", "M0 -6L6 0L0 6L-6 0Z", "M-5 -4H5L0 5Z"];

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => setWidth(element.clientWidth);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

export function AnswerChart({ chart, testId }: { chart: ChartData; testId?: string }) {
  const { ref, width } = useWidth();
  const captionRef = useRef<HTMLElement>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const id = useId();
  const downloadsAllowed = useDownloadsAllowed();
  const { kind, series } = chart;
  const label = t("chat.chart.label", {
    category: chart.category,
    series: series.map((item) => item.name).join(t("chat.chart.separator")),
    kind: t(`chat.chart.kind.${kind}`),
  });
  const fills = series.map((_item, index) => (index ? `url(#${id}-${index})` : COLORS[0]));
  const save = async () => {
    if (!captionRef.current || !ref.current) return;
    setSaving(true);
    setFailed(false);
    try {
      const png = await chartPng([captionRef.current, ref.current], width);
      downloadBlob(png, `agent-chart-${displayFileTimestamp()}.png`);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  return (
    // figcaption は figure の直下に置く（HTML の決まり）ので、見出しの行とグラフを 1 つの折り返す並びにする。
    <figure className="flex min-w-0 flex-wrap items-center gap-2" data-testid={testId}>
      <figcaption ref={captionRef} className="min-w-0 flex-1 basis-48 text-xs text-fg-muted">
        {series.length === 1 ? (
          t("chat.chart.caption", { series: series[0].name, category: chart.category })
        ) : (
          <ul className="flex flex-wrap gap-x-4 gap-y-1">
            {series.map((item, index) => (
              <li key={index} className="flex min-w-0 items-center gap-1.5">
                <svg width={24} height={12} aria-hidden="true" className="shrink-0">
                  {kind === "line" ? (
                    <LineMark index={index} path="M0 6H24" at={[[12, 6]]} />
                  ) : (
                    <rect x={6} width={12} height={12} fill={fills[index]} />
                  )}
                </svg>
                <span className="min-w-0 break-words">{item.name}</span>
              </li>
            ))}
          </ul>
        )}
      </figcaption>
      {downloadsAllowed ? (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          icon={Download}
          loading={saving}
          onClick={() => void save()}
          className="shrink-0"
          data-testid={testId ? `${testId}-download` : undefined}
        >
          {t("chat.chart.download")}
        </Button>
      ) : null}
      {failed ? (
        <div className="w-full" data-testid={testId ? `${testId}-error` : undefined}>
          <Banner severity="danger" title={t("chat.chart.downloadFailed")}>
            {t("chat.chart.downloadFailedReason")}
          </Banner>
        </div>
      ) : null}
      <div ref={ref} className="w-full min-w-0">
        {width > 0 ? (
          kind === "pie" ? (
            <Pie chart={chart} label={label} />
          ) : (
            <Plot chart={chart} width={width} label={label} fills={fills} patternId={id} />
          )
        ) : null}
      </div>
    </figure>
  );
}

function LineMark({ index, path, at }: { index: number; path: string; at: readonly (readonly [number, number])[] }) {
  return (
    <>
      <path d={path} fill="none" stroke={COLORS[index]} strokeWidth={2} strokeDasharray={DASHES[index]} />
      {at.map(([x, y], position) => (
        <path
          key={position}
          d={MARKERS[index]}
          transform={`translate(${x} ${y})`}
          fill={COLORS[index]}
          stroke="var(--color-surface)"
          strokeWidth={1}
        />
      ))}
    </>
  );
}

/** 縦棒・横棒・折れ線（目盛りの線・項目の名前・値）。 */
function Plot({
  chart,
  width,
  label,
  fills,
  patternId,
}: {
  chart: ChartData;
  width: number;
  label: string;
  fills: string[];
  patternId: string;
}) {
  const { kind, categories, series } = chart;
  const flat = kind === "bar";
  const ticks = axisTicks(
    series.flatMap((item) => item.values.filter((value) => value !== null)),
    kind !== "line"
  );
  const [low, high] = [ticks[0], ticks[ticks.length - 1]];
  const labels = tickLabels(ticks);
  const labelWidth = Math.max(...labels.map(textWidth));
  const nameWidth = Math.max(...categories.map(textWidth));
  const valueWidth = Math.max(...series.flatMap((item) => item.values.map((value) => (value === null ? 0 : textWidth(fullNumber(value))))));

  // 横棒は、名前が長ければ棒の上の行に置く（狭い画面で名前を切らない）。縦は、入らなければ斜めにする。
  const above = flat && nameWidth > width * 0.35;
  const barSize = flat ? Math.min(MAX_BAR, Math.max(10, 28 / series.length)) : 0;
  const rowHeight = barSize * series.length + 12 + (above ? LINE_HEIGHT : 0);
  const right = flat ? valueWidth + 8 : 12;
  const axis = flat ? (above ? 1 : nameWidth + 8) : labelWidth + 8;
  const slanted = !flat && nameWidth + 6 > (width - axis - right) / categories.length;
  const slantWidth = Math.min(nameWidth, 96);
  // 斜めの名前は、項目の位置から左下へ伸びる。どの名前も左端で切れない所から描き始める。
  const left = categories.reduce((edge, name, index) => {
    if (!slanted) return edge;
    const share = (index + 0.5) / categories.length;
    const reach = (Math.min(textWidth(name), slantWidth) + LINE_HEIGHT) * Math.SQRT1_2;
    return Math.max(edge, (reach - (width - right) * share) / (1 - share));
  }, axis);
  const across = Math.max(40, width - left - right);
  const band = flat ? rowHeight : across / categories.length;
  const every = slanted ? Math.ceil(LINE_HEIGHT / band) : 1;
  const bottom = flat ? LINE_HEIGHT + 4 : slanted ? slantWidth * 0.71 + 18 : LINE_HEIGHT + 6;
  const top = flat ? 4 : LINE_HEIGHT + 4;
  const length = flat ? rowHeight * categories.length : PLOT_HEIGHT;
  const height = top + length + bottom;
  const scale = (value: number) =>
    flat ? left + ((value - low) / (high - low)) * across : top + ((high - value) / (high - low)) * length;
  const zero = scale(Math.max(low, Math.min(0, high)));
  const center = (index: number) => (flat ? top : left) + band * (index + 0.5);
  const thickness = flat ? barSize : Math.max(2, Math.min(MAX_BAR * 1.5, (band * 0.72) / series.length));
  // 棒の値は、系列が 1 つで、全部の値が丸めずに入るときだけ出す（ほかは表と目盛りで読む）。
  const showValues = series.length === 1 && (flat || valueWidth + 4 <= band);
  // 横棒の目盛りは、重ならない間隔だけに名前を出す。
  const tickEvery = flat
    ? Math.ceil((labelWidth + 12) / (across / (ticks.length - 1)))
    : 1;

  return (
    <svg role="img" aria-label={label} width={width} height={height} className="block text-xs">
      <defs>
        {series.slice(1).map((_item, offset) => (
          <pattern key={offset} id={`${patternId}-${offset + 1}`} width={8} height={8} patternUnits="userSpaceOnUse">
            <rect width={8} height={8} fill={COLORS[offset + 1]} />
            <path d={TEXTURES[offset + 1]} stroke="var(--color-surface)" strokeWidth={1.5} />
          </pattern>
        ))}
      </defs>
      {ticks.map((tick, index) => (
        <g key={tick}>
          <path
            d={flat ? `M${scale(tick)} ${top}V${top + length}` : `M${left} ${scale(tick)}H${width - right}`}
            stroke={tick === 0 ? "var(--color-border-control)" : "var(--color-border)"}
          />
          {index % tickEvery === 0 ? (
            <text
              x={flat ? scale(tick) : left - 6}
              y={flat ? height - 4 : scale(tick) + 4}
              textAnchor={flat ? (above && index === 0 ? "start" : "middle") : "end"}
              className="fill-fg-muted"
            >
              {labels[index]}
            </text>
          ) : null}
        </g>
      ))}
      {categories.map((name, index) => {
        if (index % every) return null;
        const at = center(index);
        if (flat) {
          return (
            <text
              key={index}
              x={above ? left : left - 8}
              y={above ? at - rowHeight / 2 + LINE_HEIGHT : at + 4}
              textAnchor={above ? "start" : "end"}
              className="fill-fg"
            >
              {above ? fitText(name, width - left) : name}
            </text>
          );
        }
        const y = top + length + (slanted ? 12 : LINE_HEIGHT);
        return (
          <text
            key={index}
            x={at}
            y={y}
            textAnchor={slanted ? "end" : "middle"}
            transform={slanted ? `rotate(-45 ${at} ${y})` : undefined}
            className="fill-fg"
          >
            {slanted ? fitText(name, slantWidth) : name}
          </text>
        );
      })}
      {kind === "line"
        ? series.map((item, index) => {
            const points = item.values.map((value, position) =>
              value === null ? null : ([center(position), scale(value)] as const)
            );
            // 空の値では線をつながない。
            const path = points
              .map((point, position) => (point ? `${points[position - 1] ? "L" : "M"}${point[0]} ${point[1]}` : ""))
              .join("");
            return <LineMark key={index} index={index} path={path} at={points.filter((point) => point !== null)} />;
          })
        : series.map((item, index) =>
            item.values.map((value, position) => {
              if (value === null) return null;
              const start =
                center(position) + (above ? LINE_HEIGHT / 2 : 0) + (index - series.length / 2) * thickness;
              const end = scale(value);
              const size = Math.abs(end - zero);
              const inner = Math.max(1, thickness - (series.length > 1 ? 2 : 0));
              return (
                <g key={`${index}-${position}`}>
                  <rect
                    x={flat ? Math.min(zero, end) : start}
                    y={flat ? start : Math.min(zero, end)}
                    width={flat ? size : inner}
                    height={flat ? inner : size}
                    fill={fills[index]}
                  />
                  {/* 値は棒の先に置く。 */}
                  {showValues ? (
                    <text
                      x={flat ? Math.max(zero, end) + 6 : center(position)}
                      y={flat ? start + thickness / 2 + 4 : Math.min(zero, end) - 5}
                      textAnchor={flat ? "start" : "middle"}
                      className="fill-fg"
                    >
                      {fullNumber(value)}
                    </text>
                  ) : null}
                </g>
              );
            })
          )}
      {/* 項目に重ねると、その値を出す（棒・点より広い当たり）。 */}
      {categories.map((name, index) => (
        <rect
          key={index}
          x={flat ? 0 : left + band * index}
          y={flat ? top + band * index : top}
          width={flat ? width : band}
          height={flat ? band : length}
          fill="transparent"
        >
          <title>
            {[name, ...series.map((item) => `${item.name}: ${titleValue(item.values[index])}`)].join("\n")}
          </title>
        </rect>
      ))}
    </svg>
  );
}

function titleValue(value: number | null): string {
  return value === null ? t("chat.chart.noValue") : fullNumber(value);
}

const RADIUS = 88;
const PIE_SIZE = 224;

/** 円。区分の番号を円の外側と凡例の両方に置き、色が分からなくても対応が読めるようにする。 */
function Pie({ chart, label }: { chart: ChartData; label: string }) {
  const values = chart.series[0].values.map((value) => value ?? 0);
  const total = values.reduce((sum, value) => sum + value, 0);
  const point = (share: number, radius: number) => {
    const angle = share * 2 * Math.PI;
    return [PIE_SIZE / 2 + radius * Math.sin(angle), PIE_SIZE / 2 - radius * Math.cos(angle)] as const;
  };
  const starts = values.map((_value, index) => values.slice(0, index).reduce((sum, value) => sum + value, 0) / total);
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
      <svg role="img" aria-label={label} width={PIE_SIZE} height={PIE_SIZE} className="shrink-0 text-xs">
        {values.map((value, index) => {
          const share = value / total;
          if (!share) return null;
          const title = `${chart.categories[index]}: ${fullNumber(value)}（${shareText(value, total)}）`;
          const [x1, y1] = point(starts[index], RADIUS);
          const [x2, y2] = point(starts[index] + share, RADIUS);
          const [labelX, labelY] = point(starts[index] + share / 2, RADIUS + 12);
          return (
            <g key={index}>
              {share > 0.9999 ? (
                <circle cx={PIE_SIZE / 2} cy={PIE_SIZE / 2} r={RADIUS} fill={COLORS[index]}>
                  <title>{title}</title>
                </circle>
              ) : (
                <path
                  d={`M${PIE_SIZE / 2} ${PIE_SIZE / 2}L${x1} ${y1}A${RADIUS} ${RADIUS} 0 ${share > 0.5 ? 1 : 0} 1 ${x2} ${y2}Z`}
                  fill={COLORS[index]}
                  stroke="var(--color-surface)"
                  strokeWidth={2}
                >
                  <title>{title}</title>
                </path>
              )}
              {/* 細い区分の番号は、隣と重なるので凡例だけに出す。 */}
              {share >= 0.03 ? (
                <text x={labelX} y={labelY + 4} textAnchor="middle" className="fill-fg">
                  {index + 1}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
      <ol className="min-w-0 space-y-1 text-xs text-fg">
        {chart.categories.map((name, index) => (
          <li key={index} className="flex min-w-0 items-center gap-1.5">
            <svg width={12} height={12} aria-hidden="true" className="shrink-0">
              <rect width={12} height={12} fill={COLORS[index]} />
            </svg>
            <span className="tabular-nums">{index + 1}</span>
            <span className="min-w-0 break-words">{name}</span>
            <span className="tabular-nums text-fg-muted">{shareText(values[index], total)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
