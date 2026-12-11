import {
    BarChart3,
    Briefcase,
    ChevronRight,
    ClipboardList,
    Contact,
    CreditCard,
    FileText,
    Sparkles,
    Stethoscope,
    UsersRound,
} from 'lucide-react'

export const metadata = {
    title: 'Admin Card Sizes',
    description: 'Scratch mock-up for a seven-up admin dashboard card.',
    robots: {
        index: false,
        follow: false,
    },
}

const CARD_CLASSES = 'flex flex-col rounded-xl border border-slate-200/90 bg-white p-3 text-left ring-1 ring-slate-100 shadow-[0_10px_30px_-18px_rgba(15,23,42,0.45),0_1px_0_rgba(255,255,255,0.9)_inset]'

const MINI_CARDS = [
    { key: 'billing', title: 'Billing', icon: CreditCard },
    { key: 'contacts', title: 'Contacts', icon: Contact },
    { key: 'cases', title: 'Cases', icon: Briefcase },
    { key: 'providers', title: 'Providers', icon: Stethoscope },
    { key: 'equipment', title: 'Suppliers', icon: ClipboardList },
    { key: 'forms', title: 'Forms', icon: ClipboardList },
    { key: 'reports', title: 'Reports', icon: FileText },
    { key: 'assistant', title: 'Assistant', icon: Sparkles },
    { key: 'usage', title: 'Usage', icon: BarChart3 },
]

function CardHeading({ icon: Icon, title }) {
    return (
        <div className="flex items-center gap-1.5">
            <Icon className="h-4 w-4 shrink-0 text-slate-500" strokeWidth={1.8} aria-hidden="true" />
            <h3 className="min-w-0 flex-1 truncate text-[13px] font-bold leading-tight text-gray-900">{title}</h3>
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-gray-400" aria-hidden="true" />
        </div>
    )
}

function Eyebrow({ children }) {
    return <p className="text-[9px] font-semibold uppercase leading-tight tracking-wide text-gray-500">{children}</p>
}

// Variant A: one recent record plus an AI usage sum in the footer.
function RecordAndUsageCard() {
    return (
        <div className={`${CARD_CLASSES} h-[176px]`}>
            <CardHeading icon={UsersRound} title="Patients" />

            <div className="mt-2">
                <Eyebrow>Recent patient</Eyebrow>
                <div className="mt-1 flex min-w-0 items-center gap-1.5 rounded-md border border-gray-200 px-2 py-2">
                    <span className="min-w-0 flex-1 truncate text-[11px] font-medium leading-4 text-gray-900">Test Patient Alpha</span>
                    <span className="shrink-0 text-[10px] leading-3 text-gray-500">2h</span>
                </div>
            </div>

            <div className="mt-auto border-t border-gray-100 pt-2">
                <Eyebrow>AI spend · month</Eyebrow>
                <div className="mt-0.5 flex items-baseline justify-between gap-1">
                    <span className="text-lg font-bold leading-6 tracking-tight text-gray-900">$8.42</span>
                    <span className="shrink-0 text-[10px] font-semibold text-emerald-700">84%</span>
                </div>
                <span className="mt-1 block h-1 w-full overflow-hidden rounded-full bg-gray-100">
                    <span className="block h-1 w-[84%] rounded-full bg-emerald-500" />
                </span>
            </div>
        </div>
    )
}

// Variant B: two small stat tiles plus one recent activity line.
function UsageCard() {
    return (
        <div className={`${CARD_CLASSES} h-[176px]`}>
            <CardHeading icon={BarChart3} title="Usage" />

            <div className="mt-2">
                <Eyebrow>AI usage · month</Eyebrow>
                <div className="mt-1 grid grid-cols-2 gap-1">
                    <div className="rounded-md border border-gray-200 px-2 py-1.5">
                        <span className="block text-base font-bold leading-5 tracking-tight text-gray-900">$8.42</span>
                        <span className="block text-[10px] leading-3 text-gray-500">spend</span>
                    </div>
                    <div className="rounded-md border border-gray-200 px-2 py-1.5">
                        <span className="block text-base font-bold leading-5 tracking-tight text-gray-900">24</span>
                        <span className="block text-[10px] leading-3 text-gray-500">runs</span>
                    </div>
                </div>
            </div>

            <div className="mt-auto border-t border-gray-100 pt-2">
                <Eyebrow>Recent report</Eyebrow>
                <div className="mt-1 flex min-w-0 items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate text-[11px] font-medium leading-4 text-gray-900">Test Patient Bravo</span>
                    <span className="shrink-0 text-[10px] text-gray-500">2h</span>
                </div>
            </div>
        </div>
    )
}

function MiniCard({ icon: Icon, title }) {
    return (
        <div className="relative flex min-h-[96px] flex-col items-center justify-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3 py-3 text-center ring-1 ring-slate-100 lg:aspect-[4/3] lg:min-h-0">
            <span className="absolute right-3 top-3 inline-flex h-7 w-7 items-center justify-center rounded-md text-gray-500">
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </span>
            <Icon className="h-6 w-6 shrink-0 text-slate-500" strokeWidth={1.8} aria-hidden="true" />
            <h3 className="line-clamp-2 text-sm font-semibold leading-tight text-gray-900">{title}</h3>
        </div>
    )
}

function EmptySlot({ label }) {
    return (
        <div className="flex h-[176px] items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white/40 px-2 text-center text-[11px] font-medium text-slate-400">
            {label}
        </div>
    )
}

function SectionHeading({ title, caption }) {
    return (
        <div className="mb-3">
            <h2 className="text-sm font-bold text-gray-900">{title}</h2>
            <p className="text-xs text-gray-500">{caption}</p>
        </div>
    )
}

const SEVEN_COLUMNS = { gridTemplateColumns: 'repeat(7, minmax(0, 1fr))' }
const NINE_COLUMNS = { gridTemplateColumns: 'repeat(9, minmax(0, 1fr))' }

function SevenUpRow() {
    return (
        <div className="grid gap-3" style={SEVEN_COLUMNS}>
            <RecordAndUsageCard />
            <UsageCard />
            <EmptySlot label="other card" />
            <EmptySlot label="other card" />
            <EmptySlot label="other card" />
            <EmptySlot label="other card" />
            <EmptySlot label="other card" />
        </div>
    )
}

function NineUpRow() {
    return (
        <div className="grid gap-3" style={NINE_COLUMNS}>
            {MINI_CARDS.map((card) => (
                <MiniCard key={card.key} icon={card.icon} title={card.title} />
            ))}
        </div>
    )
}

// Fixed-width frames so the row is measured at the exact content width of the
// real dashboard, whatever the browser window is doing. `scale` shrinks the
// whole frame for windows too narrow to show it at 1:1.
function Frame({ contentWidth, scale = 1, children }) {
    return (
        <div className="max-w-full overflow-x-auto">
            <div
                className="bg-white shadow-[0_0_0_1px_rgba(226,232,240,1)]"
                style={{ width: contentWidth, zoom: scale }}
            >
                {children}
            </div>
        </div>
    )
}

export default function AdminCardSizesPage() {
    return (
        <div className="min-h-screen bg-slate-50 py-10">
            <style>{'nextjs-portal { display: none !important; }'}</style>

            <main className="mx-auto max-w-7xl space-y-10 px-4 sm:px-6 lg:px-8">
                <div>
                    <h1 className="text-xl font-bold text-gray-900">Admin dashboard card sizes</h1>
                    <p className="mt-1 text-sm text-gray-600">
                        Same 1216px content width as /admin (max-w-7xl, px-8). Seven up with gap-3 gives 163px
                        cards at 1440px, 127px at 1024px. Today&apos;s nine-up row gives 124px at 1440px.
                    </p>
                </div>

                <section>
                    <SectionHeading
                        title="Third row, seven up — shown at 72% so the whole row fits this window"
                        caption="1216px content with 163px cards. Two candidate cards followed by empty slots for the remaining five."
                    />
                    <Frame contentWidth={1216} scale={0.72}>
                        <SevenUpRow />
                    </Frame>
                </section>

                <section>
                    <SectionHeading
                        title="Third row, seven up — 1024px laptop, 127px cards, 1:1"
                        caption="The narrowest desktop width the row would have to survive. Three pixels wider per card than today's nine-up row."
                    />
                    <Frame contentWidth={960}>
                        <SevenUpRow />
                    </Frame>
                </section>

                <section>
                    <SectionHeading
                        title="Third row today — nine up, 124px tiles, shown at 72%"
                        caption="The current mini tile row, for comparison."
                    />
                    <Frame contentWidth={1216} scale={0.72}>
                        <NineUpRow />
                    </Frame>
                </section>

                <section>
                    <SectionHeading
                        title="Detail at 2×"
                        caption="Both candidates at double size, so the small type is easy to judge."
                    />
                    <div className="flex flex-wrap gap-8">
                        <div className="w-[163px]" style={{ zoom: 2 }}>
                            <RecordAndUsageCard />
                        </div>
                        <div className="w-[163px]" style={{ zoom: 2 }}>
                            <UsageCard />
                        </div>
                    </div>
                </section>
            </main>
        </div>
    )
}
