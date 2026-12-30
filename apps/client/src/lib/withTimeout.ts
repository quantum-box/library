/** Bound the wait. The caller still owns cancellation and resource cleanup. */
export async function withTimeout<T>(
  work: Promise<T>,
  ms: number,
  error: () => Error = () => new Error(`timed out after ${ms}ms`),
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(error()), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
