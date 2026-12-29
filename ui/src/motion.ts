// Motion that explains a change: something came, went or moved. The new state is real on the first frame, laid out
// and clickable, and what is here only draws the way there.

const reduce = matchMedia('(prefers-reduced-motion: reduce)')
/** Reduce Motion is on in the system: everything goes straight to its end state. */
export const calm = (): boolean => reduce.matches
