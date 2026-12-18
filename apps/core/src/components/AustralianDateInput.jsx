'use client'

import { useEffect, useState } from 'react'
import { formatAustralianDate, parseAustralianDateInput } from '@/lib/australianDate'

/**
 * Date entry that always displays dd/mm/yyyy regardless of browser locale.
 * The value/onChange contract stays ISO (YYYY-MM-DD) like the stored records.
 */
export default function AustralianDateInput({
    value,
    onChange,
    onBlur,
    className = '',
    placeholder = 'dd/mm/yyyy',
    ...props
}) {
    const [text, setText] = useState(() => formatAustralianDate(value))

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setText((current) => {
            if (parseAustralianDateInput(current) === parseAustralianDateInput(value)) return current
            return formatAustralianDate(value)
        })
    }, [value])

    function handleChange(event) {
        const next = event.target.value
        setText(next)
        onChange?.(parseAustralianDateInput(next))
    }

    function handleBlur(event) {
        const parsed = parseAustralianDateInput(text)
        if (parsed) setText(formatAustralianDate(parsed))
        onBlur?.(event)
    }

    return (
        <input
            {...props}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            placeholder={placeholder}
            value={text}
            onChange={handleChange}
            onBlur={handleBlur}
            className={className}
        />
    )
}
