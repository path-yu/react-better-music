import { TabBar, type TabBarOption, type TabBarProps } from './TabBar'

export type FilterTabsOption = TabBarOption

/**
 * Backwards-compatible filter tab wrapper. Styling and layout now live in the
 * shared two-style TabBar controlled by Settings → 标签栏样式.
 */
export function FilterTabs(props: TabBarProps) {
  return <TabBar {...props} />
}
