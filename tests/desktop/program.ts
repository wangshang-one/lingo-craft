// For a program that is judged by its exit code. Node exits with 0 when an unresolved promise is
// the only work left, so 0 is set after the last check alone (tests/desktop-program.test.ts).
export function runProgram(main: () => Promise<void>): void {
  process.exitCode = 1
  void main().then(
    () => {
      process.exitCode = 0
    },
    (error: unknown) => console.error(error)
  )
}
