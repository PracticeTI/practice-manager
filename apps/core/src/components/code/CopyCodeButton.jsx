'use client'

import { useEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'

export default function CopyCodeButton({ targetId = 'code-content' }) {
  const [copied, setCopied] = useState(false)
  const timeoutRef = useRef(null)

  useEffect(() => () => {
    if (timeoutRef.current) clearTimeout(timeoutRef.current)
  }, [])

  async function handleCopy() {
    const target = document.getElementById(targetId)
    if (!target) return
    try {
      await navigator.clipboard.writeText(target.textContent || '')
      setCopied(true)
      if (timeoutRef.current) clearTimeout(timeoutRef.current)
      timeoutRef.current = setTimeout(() => setCopied(false), 2000)
    } catch {
      setCopied(false)
    }
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="inline-flex items-center gap-1.5 rounded-md border border-[#d1d9e0] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1f2328] shadow-sm transition-colors hover:bg-[#f3f4f6]"
    >
      {copied ? (
        <Check className="h-3.5 w-3.5 text-[#1a7f37]" aria-hidden="true" />
      ) : (
        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
      )}
      {copied ? 'Copied' : 'Copy'}
    </button>
  )
}
