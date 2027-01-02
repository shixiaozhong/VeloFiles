# NSH File Explorer — Design System & Motion Inventory

## Runtime themes

WinUI is the default. VeloFiles Classic uses the original neutral surfaces, 6pt corners and accent palettes. Apple, Material, shadcn and HeroUI share the same file manager layout. Keep file rows, title bar hit targets, selection, focus and scroll identity stable on a live switch. Use shadcn-nsh for control geometry and feedback. File, Git and plugin roles remain application tokens. Apply the resolved palette once through selectTheme.

| Interaction | Motion | Reduced motion |
| --- | --- | --- |
| Change design, appearance or accent | Update surfaces and the selected preview together, without remounting the shell | Immediate |
| Choose a design preview | Focus ring, hover wash and pressed feedback | No scale |
| Extension commands, settings and previews | Use host controls, hover, keyboard focus and dialog transitions. Remove registrations immediately on disable or upgrade | No extra motion |
| Plugin updates in Settings | Show the unread count at the end of the Plugins row. Keep the row and icon fixed. Clear the count when viewing updates, with the usual navigation hover, press and focus feedback. | Immediate count changes, shared navigation presets |
| Standard controls and dialogs | Active shadcn-nsh control and surface presets | Use the library's reduced motion settings |
| Delete failure details, retries and permanent deletion | Standard dialog and button presets. Close details before confirmation and update the list after deletion. | Inherit reduced motion, no custom transitions |
| Recycle Bin details | Share the directory header, row states, resize handles and selection box. Keep headings and cells aligned while scrolling or dragging a divider. Update sort arrows, selected rows, restore count and status together. Release hides the box and keeps the selection. | Direct pointer tracking and immediate list updates. Inherit control presets for hover, focus and press. |
| Adjust a HeroUI slider | The capsule extends above and below the rail. Its neutral edge stays visible as the thumb follows the pointer and compresses slightly on press. | Keep direct tracking and use the theme's reduced motion settings. |
| Adjust a Classic or shadcn slider | Classic uses a raised 18px thumb that grows to 20px while dragging with a pointer. The shadcn thumb has a neutral edge and keeps its accent ring for keyboard focus. | Keep direct tracking and use the theme's reduced motion settings. |
| Adjust interface text size | The thumb grows on hover and press. It snaps to seven stops and updates the sample immediately. Release applies the new size across the app. | Keep the thumb at its resting size and update the sample immediately. |

## Desktop typography

`src/ui/typography.ts` defines the shared desktop scale. Use `Text` or `TruncatedText` with a `variant` for interface copy. The default is `body`. Native controls and shadcn-nsh use the same sizes through `textMetrics` and the resolved theme tokens. Keep document and code preview typography with the content renderer.

| Variant | Size / line height | Use |
| --- | --- | --- |
| `caption` | 11 / 16 | Badges and small annotations |
| `detail` | 12 / 16 | Descriptions, metadata and status |
| `body` | 13 / 18 | File names, menu options and ordinary text |
| `control` | 13 / 18 | Buttons, pickers, text fields and tabs |
| `setting` | 13 / 18 | Settings row names, medium weight |
| `section` | 14 / 20 | Group headings and empty states |
| `page` | 18 / 26 | Page and dialog headings |
| `display` | 20 / 28 | Welcome heading |

The active design supplies weight and letter spacing. Keep explicit emphasis for selected states and settings labels. The font preference defaults to 14 at 100% and applies once through NSH font scaling. Let NSH detect overflow in the laid-out text. Supply an explicit tooltip when a label omits information such as a file extension. Keep control heights and file row targets stable across designs.

## Window background

Keep one continuous theme tint above the wallpaper or Windows material and below all content. Title bar, address bar, sidebar and workspace share it. Keep resting embedded fields clear on this layer. In Settings, let group backgrounds show the same surface as the navigation rail. Keep the theme’s card borders and shadows to separate groups. Preserve the fills of controls, theme previews and popovers.

## Custom explorer controls

Use `src/ui/chrome.ts` from reactive style and class props. Read `control("list")` for row washes, `control("field")` for the address field and `control("tabs")` for active tabs and segmented controls. Keep the cursor border and drop state distinct from selection. Preserve file, Git, destructive and status colors. Use surface edges and shadows for cards, popovers and modals. Keep one-point border slots, row sizes, drag bounds and toolbar spacing stable. Use `buttonLook` for small custom buttons without applying its layout or hit slop.

## Visual Direction

Inspired by Windows 11 **Files** (`files-community/Files`): a calm, native, high-clarity desktop file explorer built on Fluent-style neutral layered surfaces, crisp hairline borders, restrained accent color, and generous scanning lanes.

- **Target platform family**: Windows desktop. Compact pointer-and-keyboard density (28–32pt controls, 14–16pt icons, 24pt compact and 28pt normal file rows, 40pt custom title/tab bar).
- **Shell**: Custom `TitleBar` (`titleBar: { style: "hidden", height: 40 }`) carrying browser-style folder tabs + Command/Address bar + `ResizablePanelGroup` (Left Sidebar | Main File List/Grid | Collapsible Details Pane) + 28pt Status Bar.

## Semantic Theme Tokens (`nsh.json`)

All presentation colors resolve from semantic tokens in light and dark appearance:

- **Surfaces**: `background` (window chrome / toolbar), `card` (main file canvas & details pane), `sidebar` (left navigation rail), `popover` (menus, dialogs, tooltips), `muted` (hover/subtle fills), `accent` (selection & hover highlight).
- **Text**: `foreground` (primary labels & file names), `muted-foreground` (dates, sizes, types, paths, empty hints).
- **Interactive**: `primary` / `primary-foreground` (default commit actions, drive usage fill, active tab indicator), `destructive` (delete confirmation & error states), `border` / `input` / `ring` (1px hairlines and outward focus ring).
- **File semantic roles**: `folder` (warm amber folder glyph), `code` (cool indigo code glyph), `media` (emerald image/media glyph), `archive` (amber/orange archive glyph), and `git-clean` / `git-modified` / `git-added` / `git-untracked` / `git-conflict` / `git-ignored` / `git-badge-fg` (TortoiseGit-style bottom-left icon overlays).
- **Radii**: `radius` (6pt controls, menus, rows), `radius-lg` (8pt cards, dialogs, tabs).

## Motion Tokens (`src/ui/motion.ts`)

| Token | Duration | Usage |
| --- | --- | --- |
| `instant` | 120ms | Hover wash, border & color transitions |
| `fast` | 180ms | App-specific toggles and tab close |
| `base` | 240ms | Menu/popover exit, selection & layout transitions |
| `slow` | 360ms | Dialog/menu entrance |

## Screen Motion Inventory

| State Change | Tool & Tokens | Reduced Motion |
| --- | --- | --- |
| Choose a file or folder in an Explorer window | Share one picker across extraction, shortcuts, Smart Collections, organizer rules, wallpaper and terminal settings. Keep the originating draft intact. Update the path and list together with sidebar and file list icons in fixed slots. In file mode, highlight the selected file and update the name field immediately. Show the file type beside the name and reveal the complete extension list in its menu, even for a single filter. Keep folders visible when filtering. Cancel or Escape returns without applying changes. | Instant navigation and selection with the shared dialog reduced-motion preset |
| Windows integration in Settings and onboarding | Keep the existing Switch feedback and focus. Show taskbar guidance with an info icon, foreground text and a theme-tinted background. Update it immediately when either setting changes. | Instant text update and the shared Switch reduced-motion preset |
| Toolbar / command button hover | Library button hover or list wash | Instant feedback |
| File drag over a breadcrumb | Highlight the valid destination with the theme drop feedback and a primary outline. The drag badge shows the action and folder. Both update immediately with the pointer. | Instant |
| Toolbar / command button press | Theme button press or compact press feedback | No transform |
| DiskTree toolbar resize | Keep depth controls visible. Collapse labels to tooltips, then group scan options in the shared overflow menu as the pane narrows. | Instant layout changes and shared menu feedback |
| Shift over the toolbar or menu delete action | Swap the label and shortcut immediately, keeping the icon and press feedback in place | Same instant label change |
| Sidebar item & file row hover / press | Current list hover, press and selected fills, without scaling | Instant |
| Active tab switch & overflow scroll | Theme indicator, smooth scroll into view | Instant scroll |
| New menu and document dialog | Reuse the menu and dialog transitions. Show system icons with a fallback and group related document types with separators. Selecting a type opens its naming field with the base name selected. | No additional animation |
| Dropdown Menu & ContextMenu open / close | Theme menu popup recipe | Library reduced motion settings |
| Dialog (New Folder / New File / Rename) open / close | `Dialog` `animation="fade"` | Instant |
| Grid image to Quick Look and back | Shared image bounds with object containment (base, 240ms) when both surfaces are ready | Instant, skip the shared transition |
| Quick Look failure and retry | Keep the header and Open action in place. Replace the body with the failure reason and Retry. Reuse the delayed loading state on retry and the button's standard feedback. | Instant |
| Terminal path and update proxy edits | Keep the caret and draft stable while typing. Commit on blur or Enter, or when Done is pressed. Use existing input focus and button feedback. | Instant |
| File name hints and restored scroll position | Let NSH show overflow hints. Restore the list without animation and yield to user input immediately. | Instant |
| Details / Preview pane show / hide | `LayoutAnimation` (`base`, 240ms) triggered on user toggle | Instant (skip `LayoutAnimation` when `reduceMotion()`) |
| Drive usage bar fill | Static / `transition-all duration-200` on refresh | Instant |
| File list scroll & row recycling | No per-row enter animation on recycled `List` cells (avoids flicker on large directories); Git status overlays appear cleanly without row enter motion | None |
| Status bar Git branch pill | Theme hover and pressed fills | Instant |
| Sidebar update button | A fixed 24 × 24 button swaps between download, spinner and restart icons. Only the spinner rotates. All states use the sidebar's compact press feedback. | `motion-reduce:animate-none` and shared reduced-motion press feedback |
| File Shelf dock show / hide & drop highlight | `LayoutAnimation` (`200ms`) on open/close; `transition-colors duration-120` drop-target highlight | Instant (skip `LayoutAnimation` when `reduceMotion()`) |
| Transfer pause / resume banner state | Semantic `warning` progress bar & icon swap with instant pause/resume button feedback | Instant |
| Task results | Remove progress immediately on completion or cancellation. Use the existing toast for feedback and keep only failures in the bottom bar until dismissed. | Instant |
| File list, shortcut and Shelf drags | Move one badge per window using native translation values. Highlight valid folders, shortcuts, tags, Shelf surfaces and tab destinations. When a selection includes a folder, show both new-tab and pin-to-Favorites hints in the source window from drag start through release or cancellation. During Windows file drags, show the source over the file pane and the actual move or copy action over a valid folder. Update on hover and Ctrl changes. Suppress tab path tooltips during file drags. Hide the badge while pointer coordinates are unavailable. Clear the badge and target highlight together on leave, release or Escape. | Follow the pointer directly, without easing or delayed frames |
| Sidebar drag between sections | Highlight the insertion slot immediately. Hovering over the Favorites or Tags switch for 320 ms reveals its targets while keeping the drag source mounted. | Keep the hover delay, no animated transition |
| Column drags | Use the file preview for ancestor and active rows. Dim sources and highlight the receiving column or folder. | Instant |
| Pane header drag | Move the NSH preview with the pointer. Highlight the opposite pane for swap or the title bar for detach. Clear on drop or Escape. | Instant |
| Organizer rules and steps | Show a grip and label preview. Highlight the receiving row and apply the new order only on release. | Instant |
| Tab drag | NSH moves the preview. Show an insertion line on reorder, a highlighted tab after 400 ms of dwell or immediately with Shift, and a left or right highlight over the workspace. Show a window badge for detach or transfer. | Keep the dwell delay, no animation |
| Release notes tab | Select the window's release notes tab with the standard tab feedback. Keep the heading and actions visible while the notes scroll. Wrap feature cards in narrow windows. Use the shared button feedback for GitHub, download and restart. | Instant tab and layout changes, shared reduced-motion controls |
| First-run Welcome Onboarding modal (`OnboardingModal`) | Modal fade, shared button hover, press and keyboard focus. Step content, translated labels and shortcut hints update immediately. Keep the header and footer fixed while the body scrolls. | Instant selection and content changes, shared control presets |
| DiskTree mode switcher (`Analyzer` / `Duplicates` / `Health`) & filter pills | Theme tab indicator and focus ring | Instant |
| DiskTree Duplicates & Space Health list rows & selection checkboxes | Theme list feedback with no entrance animation on recycled rows | Instant |
| DiskTree NTFS Hardlink merge confirmation modal | `Dialog` `animation="fade"` | Instant |
| 3D model turntable auto-rotate (`Model3dViewer`) | Continuous `requestAnimationFrame` yaw orbit (`0.45 rad/s`) when enabled; pauses while dragging | Disabled (`reduceMotion()` suppresses turntable rotation) |
| Live / continuous indicator | None (directory listing is fast local I/O; brief text loading state if pending; deterministic `ProgressBar` during funnel dedupe / hardlink merge) | None |
| Smart Collections plugin tab, sidebar rows and results banner | Existing hover wash and selected states, list refresh without row animation | Instant |
| Collection rule dialog and deletion confirmation | Dialog fade, focus returns on dismissal, menu and chip transitions follow shared controls | Instant |
| Organizer plugin settings, rules & folder banner | Existing settings rows, switch and button state transitions. Show counts after preview. | No layout animation or repeated motion. |
| Organizer editor, transfer and preview | Standard modal and focus behavior, static affected paths and conflict markers. | Respect reduced motion via shared controls. |

## Keyboard & Accessibility Contract

- `Alt+Left` / `Alt+Right` / `Alt+Up`: Back / Forward / Up to parent directory
- `Ctrl+T` / `Ctrl+W`: New tab / Close active tab
- `Ctrl+L`: Focus address bar to edit path directly
- `Ctrl+F`: Focus search/filter input
- `Ctrl+Shift+N`: New folder dialog
- `F2`: Rename selected item
- `F5` / `Ctrl+R`: Refresh current directory
- `Ctrl+C` / `Ctrl+X` / `Ctrl+V`: Copy / Cut / Paste selected items
- `Delete` / `Shift+Delete`: Move selected items to Recycle Bin / Permanently delete (`AlertDialog`)
- `Space`: Toggle Quick Look preview overlay for selected item (`Left` / `Right` steps between items)
- `Alt+Shift+P`: Toggle Dual Pane mode
- `Alt+Shift+S`: Toggle File Shelf staging dock
- `Escape`: Dismiss active overlay, exit path editing, or clear search
- Every icon-only button has an `accessibilityLabel` and `Tooltip`; all controls use `nsh/base` primitives with `focus-visible:` rings.

## Plugin runtime and installation (Windows desktop)

Users compare plugin workload and decide whether to stop a worker or trust an installation.
The existing settings scroll area owns layout. The runtime tab owns one polling timer.
The host owns counters and grants. Keep row identity by plugin ID, expose status in text,
and use focusable, labelled tabs and buttons for pointer, keyboard and touch input.

| Change | Feedback |
| --- | --- |
| Switch to runtime | Existing Tabs indicator and hover wash |
| Inspect live metrics | Replace numbers in place without animation or focus changes |
| Stop a worker or review access | Existing button press and dialog transitions |
| Install or update a plugin | Keep the progress label and icon legible on the disabled button surface. Block repeat presses until the operation ends. |
| Close the plugin access dialog | Resolve the decision immediately. Keep the reviewed plugin, publisher and permissions in place until the whole dialog fades out. |
| Read publisher status | Show the static blue Official badge only after signature verification. Hover or focus reveals the shared tooltip. Keep the verified publisher and requested permissions visible during review. |
| Review unsigned legacy plugins | One startup notice, a static count in Plugins, and keyed rows in Installed. Reuse button press and access dialog transitions. Replace a row only after verification, with no looping motion. |
| Missing data or error | Static localized feedback with no flashing or looping |
| Reduced motion | Inherit the shared controls' reduced motion settings |

## Extension surfaces

Use the existing controls and theme for contributed badges, previews, folder banners and overlays. Preserve their hover, selection and keyboard behavior. Unmount immediately on disable or upgrade. Respect the host reduced-motion preference and avoid transitions on file-list refresh.
