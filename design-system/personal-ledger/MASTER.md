# Personal Ledger · Apple HIG Design System Master File

> 唯一设计规范真源，与 `public/styles.css`、Electron 桌面端与 Capacitor 移动端严格同步。

---

## 1. Design Thesis & Signature

- **核心任务**：让用户在 10 秒内看清「资金 − 负债 + 囤货 = 净资产」全貌，并低摩擦完成每日盘点与快照归档。
- **视觉性格**：克制、精准、银行级对账单质感；去装饰化（不使用 3D 卡片倾斜、悬浮光球或内容层毛玻璃）。
- **唯一记忆点（Signature Element）**：**Ledger Balance Bar（精密资产构成条）+ Snapshot Archive Stamp（每日归档时间戳印记）**。

---

## 2. Semantic Color Tokens (WCAG AA 4.5:1+)

| Role | CSS Variable | Light | Dark | Usage |
| :--- | :--- | :--- | :--- | :--- |
| Canvas | `--bg` | `#F5F6F8` | `#0B0F17` | 页面底色（Grouped Primary） |
| Surface | `--surface` | `#FFFFFF` | `#141A24` | 实体内容卡片（Grouped Secondary） |
| Subtle Surface | `--surface-subtle` | `#EEF1F6` | `#1C2433` | 嵌套区域、输入框、Elevated Sheet |
| Primary Ink | `--ink` | `#111827` | `#F2F5F9` | 净资产大数、标题、正文 |
| Secondary Ink | `--muted` | `#4B5565` | `#A3B1C6` | 副标题、表头、公式说明 |
| Tertiary / Chart | `--subtle` / `--chart-label` | `#596579` | `#8E9EB5` | 坐标轴、时间戳、次级导航（>=5.5:1） |
| Accent CTA | `--accent` / `--primary-bg` | `#1D4ED8` | `#60A5FA` / `#2563EB` | 每屏最多 1 个主 CTA 与激活态指示 |
| Gain Ink | `--gain-ink` | `#047857` | `#34D399` | 正收益、已归档（必须配 `▲` / `✓`） |
| Loss Ink | `--loss-ink` | `#B91C1C` | `#F87171` | 负收益、负债、危险操作（必须配 `▼` / `!`） |

---

## 3. Typography & Tabular Numerals

- **Font Stack**：`-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "PingFang SC", "Hiragino Sans GB", "Segoe UI", "Microsoft YaHei", sans-serif`
- **Numeric Discipline**：所有金额、涨跌、日期时间必须带 `.num`（`font-variant-numeric: tabular-nums`）。
- **Minimum Size**：任何辅助文字、图表轴标签、底栏文字不得低于 `12px`（`0.75rem`）。

---

## 4. Liquid Glass Layer Discipline

- **Functional Layer Only**：仅 `.topbar`（桌面）与 `.mobile-bottom-nav`（移动端悬浮胶囊）使用 `backdrop-filter: blur(24px) saturate(1.4)` + 内高光描边。
- **Content Layer**：所有卡片、表格、登录框、弹窗面板保持实体不透明背景，禁止叠加 blur。
- **System Fallbacks**：完整支持 `prefers-color-scheme`（默认跟随系统，设置内支持三态切换）、`prefers-reduced-motion: reduce`、`prefers-reduced-transparency: reduce` 与 `prefers-contrast: more`。

---

## 5. Interaction & Platform Floor

- **Mobile Touch Targets**：移动端交互控件热区 `>= 44×44px`，相邻间距 `>= 8px`。
- **Mobile Bottom Sheet**：顶部提供 `38×5px` Grabber，支持下滑超过 `82px` 关闭，无未保存修改时支持点遮罩关闭。
- **Destructive Dialogs**：确认删除/覆盖类弹窗默认将键盘焦点落在「取消」按钮，关闭后归还焦点。
- **Electron Desktop**：窗口背景随 `nativeTheme.shouldUseDarkColors` 动态匹配，原生菜单栏完整映射核心视图与快捷操作（`CmdOrCtrl+1..5`、`CmdOrCtrl+K`、`CmdOrCtrl+S`、`CmdOrCtrl+Shift+M`）。
