/** Shared state for the mocked `next/headers` so Route Handlers see the headers of the simulated request. */
export const requestHeaders: { current: Headers } = { current: new Headers() };
