// [shell] Icon in front of a tab name. Which tab uses which icon: layout/tabbar.config.json "icons" (plain line icons,
// not the companies' logos). An unknown name or tab gets the globe.
import { Asterisk, Bot, Braces, CodeXml, Globe, Layers, MessageCircle, Orbit, Sparkle, SquareTerminal, Users, type LucideIcon } from 'lucide-react'
import cfg from '../layout/tabbar.config.json'

const ICONS: Record<string, LucideIcon> = {
  asterisk: Asterisk,
  bot: Bot,
  braces: Braces,
  code: CodeXml,
  globe: Globe,
  layers: Layers,
  message: MessageCircle,
  orbit: Orbit,
  sparkle: Sparkle,
  terminal: SquareTerminal,
  users: Users
}

export function TabIcon({ id }: { id: string }): React.JSX.Element {
  const Icon = ICONS[(cfg.icons as Record<string, string>)[id] ?? ''] ?? Globe
  return <Icon className="tab-ico" size={14} strokeWidth={1.75} aria-hidden />
}
