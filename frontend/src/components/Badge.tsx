import type { ReactNode } from 'react'

/** Inline metadata such as format, timebox or state. */
export function Badge({ children }: { children: ReactNode }) {
  return <span className="badge">{children}</span>
}
