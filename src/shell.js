// 스토어 앱(app/ 폴더의 Expo 껍데기) 안에서 열렸는지. 앱은 주소에 ?shell=ios-app 또는 ?shell=android-app 을 붙여 연다.
// 브라우저에서는 '' (아무 동작도 바뀌지 않음).
export const SHELLS = ['ios-app', 'android-app'];

export function detectShell(loc) {
  try {
    const q = new URLSearchParams((loc && loc.search) || '').get('shell');
    return SHELLS.includes(q) ? q : '';
  } catch (_) {
    return '';
  }
}
