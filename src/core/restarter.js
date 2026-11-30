// 카메라 시작 요청을 한 줄로 세운다. 시작 중에 또 요청이 오면 끝난 뒤 한 번 더 시작한다(여러 번 와도 한 번).
export function createRestarter(startFn) {
  let current = null, again = false;
  async function run() {
    try {
      do { again = false; await startFn(); } while (again);
    } finally {
      current = null;
    }
  }
  return {
    request() {
      if (current) { again = true; return current; }
      current = run();
      return current;
    },
    get busy() { return current !== null; },
  };
}
