import { Fragment, type ReactNode } from 'react'
import { ContextMenu } from '@pikoloo/darwin-ui'

export interface RowMenuAction {
  key: string
  label: ReactNode
  icon?: ReactNode
  disabled?: boolean
  destructive?: boolean
  separatorBefore?: boolean
  onSelect: () => void
}

/**
 * One right-click menu for every row in the app, built from darwin's
 * ContextMenu so sidebar destinations and song rows share the same surface,
 * radius, animation and keyboard behaviour.
 *
 * `asChild` expects the child to forward `onContextMenu` (sidebar rows do).
 * Rows that don't get a `display: contents` wrapper instead, which keeps the
 * grid/flex layout untouched.
 */
export function RowContextMenu({
  items,
  children,
  asChild = true,
}: {
  items: RowMenuAction[]
  children: ReactNode
  asChild?: boolean
}) {
  return (
    <ContextMenu>
      {asChild ? (
        <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      ) : (
        <ContextMenu.Trigger className="contents">{children}</ContextMenu.Trigger>
      )}
      {/* Portal sits in <body>: raise it above the immersive player overlay. */}
      <ContextMenu.Content glass className="z-[1000]">
        {items.map((item) => (
          <Fragment key={item.key}>
            {item.separatorBefore ? <ContextMenu.Separator /> : null}
            <ContextMenu.Item
              disabled={item.disabled}
              destructive={item.destructive}
              onSelect={item.onSelect}
            >
              <span className="flex items-center gap-2">
                {item.icon}
                {item.label}
              </span>
            </ContextMenu.Item>
          </Fragment>
        ))}
      </ContextMenu.Content>
    </ContextMenu>
  )
}
