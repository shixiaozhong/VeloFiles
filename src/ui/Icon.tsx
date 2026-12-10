// Official NSH vector icon wrapper over `nsh-icon` + `nsh-icon-lucide`.
import { Icon as NshIcon } from "nsh-icon";
import {
  AppWindow,
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  BookOpen,
  Calculator,
  ChartPie,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  CircleArrowUp,
  ClipboardPaste,
  Cloud,
  CloudDownload,
  Columns2,
  Columns3,
  Command,
  Contrast,
  Copy,
  CornerDownLeft,
  Database,
  Download,
  Ellipsis,
  ExternalLink,
  Eye,
  EyeOff,
  File,
  FileArchive,
  FileAudio,
  FileBraces,
  FileCode,
  FileCog,
  FileDiff,
  FileImage,
  FileLock,
  FilePlus,
  FileSpreadsheet,
  FileTerminal,
  FileText,
  FileType,
  FileVideo,
  Film,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  FolderSymlink,
  GitBranch,
  GripVertical,
  HardDrive,
  House,
  Image as ImageIcon,
  Inbox,
  Info,
  Keyboard,
  LayoutGrid,
  Link2,
  List,
  LoaderCircle,
  Lock,
  Minus,
  Monitor,
  Moon,
  Music,
  PanelLeft,
  PanelRight,
  Pause,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plus,
  Redo2,
  RefreshCw,
  Repeat,
  RotateCcw,
  RotateCw,
  Scissors,
  Search,
  Settings,
  Shield,
  Star,
  Sun,
  Tag,
  Terminal,
  Trash2,
  Undo2,
  Volume2,
  VolumeX,
  X,
  Zap,
} from "nsh-icon-lucide";

export type IconName =
  | "arrow-left"
  | "arrow-left-right"
  | "arrow-right"
  | "arrow-up"
  | "arrow-up-down"
  | "refresh-cw"
  | "chevron-left"
  | "chevron-right"
  | "chevron-down"
  | "chevron-up"
  | "home"
  | "hard-drive"
  | "monitor"
  | "download"
  | "file-text"
  | "image"
  | "music"
  | "film"
  | "plus"
  | "folder-plus"
  | "file-plus"
  | "scissors"
  | "copy"
  | "clipboard-paste"
  | "pencil"
  | "trash-2"
  | "search"
  | "x"
  | "check"
  | "more-horizontal"
  | "external-link"
  | "eye"
  | "eye-off"
  | "list"
  | "layout-grid"
  | "columns-2"
  | "columns-3"
  | "panel-left"
  | "panel-right"
  | "sun"
  | "moon"
  | "contrast"
  | "folder"
  | "file"
  | "file-code"
  | "file-braces"
  | "file-cog"
  | "file-lock"
  | "file-terminal"
  | "file-spreadsheet"
  | "file-diff"
  | "file-type"
  | "file-image"
  | "file-audio"
  | "file-video"
  | "file-archive"
  | "book-open"
  | "database"
  | "git-branch"
  | "grip-vertical"
  | "minus"
  | "terminal"
  | "info"
  | "alert-circle"
  | "pin"
  | "pin-off"
  | "settings"
  | "zap"
  | "calculator"
  | "shield"
  | "command"
  | "corner-down-left"
  | "app-window"
  | "folder-open"
  | "folder-input"
  | "folder-symlink"
  | "inbox"
  | "link-2"
  | "keyboard"
  | "star"
  | "undo-2"
  | "redo-2"
  | "play"
  | "pause"
  | "volume-2"
  | "volume-x"
  | "repeat"
  | "rotate-ccw"
  | "rotate-cw"
  | "tag"
  | "chart-pie"
  | "circle-arrow-up"
  | "cloud"
  | "cloud-download"
  | "loader-circle"
  | "lock";

export type IconTone =
  | "default"
  | "muted"
  | "primary"
  | "primary-foreground"
  | "destructive"
  | "folder"
  | "code"
  | "media"
  | "archive"
  | "success"
  | "warning";

const ICONS: Record<IconName, string> = {
  "arrow-left": ArrowLeft,
  "arrow-left-right": ArrowLeftRight,
  "arrow-right": ArrowRight,
  "arrow-up": ArrowUp,
  "arrow-up-down": ArrowUpDown,
  "refresh-cw": RefreshCw,
  "chevron-left": ChevronLeft,
  "chevron-right": ChevronRight,
  "chevron-down": ChevronDown,
  "chevron-up": ChevronUp,
  home: House,
  "hard-drive": HardDrive,
  monitor: Monitor,
  download: Download,
  "file-text": FileText,
  image: ImageIcon,
  music: Music,
  film: Film,
  plus: Plus,
  "folder-plus": FolderPlus,
  "file-plus": FilePlus,
  scissors: Scissors,
  copy: Copy,
  "clipboard-paste": ClipboardPaste,
  pencil: Pencil,
  "trash-2": Trash2,
  search: Search,
  x: X,
  check: Check,
  "more-horizontal": Ellipsis,
  "external-link": ExternalLink,
  eye: Eye,
  "eye-off": EyeOff,
  list: List,
  "layout-grid": LayoutGrid,
  "columns-2": Columns2,
  "columns-3": Columns3,
  "panel-left": PanelLeft,
  "panel-right": PanelRight,
  sun: Sun,
  moon: Moon,
  contrast: Contrast,
  folder: Folder,
  file: File,
  "file-code": FileCode,
  "file-braces": FileBraces,
  "file-cog": FileCog,
  "file-lock": FileLock,
  "file-terminal": FileTerminal,
  "file-spreadsheet": FileSpreadsheet,
  "file-diff": FileDiff,
  "file-type": FileType,
  "file-image": FileImage,
  "file-audio": FileAudio,
  "file-video": FileVideo,
  "file-archive": FileArchive,
  "book-open": BookOpen,
  database: Database,
  "git-branch": GitBranch,
  "grip-vertical": GripVertical,
  minus: Minus,
  terminal: Terminal,
  info: Info,
  "alert-circle": CircleAlert,
  pin: Pin,
  "pin-off": PinOff,
  settings: Settings,
  zap: Zap,
  calculator: Calculator,
  shield: Shield,
  command: Command,
  "corner-down-left": CornerDownLeft,
  "app-window": AppWindow,
  "folder-open": FolderOpen,
  "folder-input": FolderInput,
  "folder-symlink": FolderSymlink,
  inbox: Inbox,
  "link-2": Link2,
  keyboard: Keyboard,
  star: Star,
  "undo-2": Undo2,
  "redo-2": Redo2,
  play: Play,
  pause: Pause,
  "volume-2": Volume2,
  "volume-x": VolumeX,
  repeat: Repeat,
  "rotate-ccw": RotateCcw,
  "rotate-cw": RotateCw,
  tag: Tag,
  "chart-pie": ChartPie,
  "circle-arrow-up": CircleArrowUp,
  cloud: Cloud,
  "cloud-download": CloudDownload,
  "loader-circle": LoaderCircle,
  lock: Lock,
};

const TONE_CLASS: Record<IconTone, string> = {
  default: "text-foreground",
  muted: "text-muted-foreground",
  primary: "text-primary",
  "primary-foreground": "text-primary-foreground",
  destructive: "text-destructive",
  folder: "text-folder",
  code: "text-code",
  media: "text-media",
  archive: "text-archive",
  success: "text-success",
  warning: "text-warning",
};

export function Icon(props: {
  name: IconName;
  size?: number;
  tone?: IconTone;
  class?: string;
}) {
  return (
    <NshIcon
      icon={ICONS[props.name]}
      size={props.size ?? 16}
      strokeWidth={1.75}
      class={`${TONE_CLASS[props.tone ?? "default"]} ${props.class ?? ""}`}
    />
  );
}
