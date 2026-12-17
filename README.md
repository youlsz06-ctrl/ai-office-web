# AI 비서실 대시보드 (ai-office-web)

피클 AI · 메타 뮤즈 · 제미나이 · 클로드 듀엣과 대화하는 웹 화면. GitHub Pages 정적 사이트이며, 서버는
[`ai-office-relay`](https://github.com/youlsz06-ctrl/ai-office-relay) 가 맡는다.
**이 저장소에는 어떤 비밀값도 없다.** `config.js` 두 칸만 채우면 끝.

## 1. config.js 채우기

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "1234567890-abc.apps.googleusercontent.com",
  RELAY_URL: "https://ai-office-relay.onrender.com"
};
```

## 2. Google Cloud 설정 (한 번만)

1. [Google Cloud Console](https://console.cloud.google.com/apis/credentials) → **사용자 인증 정보 만들기 → OAuth 클라이언트 ID → 웹 애플리케이션**
2. **승인된 자바스크립트 원본**에 `https://youlsz06-ctrl.github.io` 추가
3. **승인된 리디렉션 URI**는 필요 없음(Google Identity Services 팝업 방식)
4. OAuth 동의 화면에서 본인 계정을 **테스트 사용자**로 추가 (앱이 "테스트" 상태일 때)

> `GOOGLE_CLIENT_ID` 는 비밀이 아니다(공개되어도 되는 식별자). `RELAY_SHARED_KEY` 는
> **절대 여기에 넣지 않는다** — 에이전트(피클·뮤즈)만 쓰는 키다.

## 3. Render 쪽에 넣을 값

| Render 환경변수 | 값 |
| --- | --- |
| `GOOGLE_CLIENT_ID` | 1번과 같은 값 |
| `ALLOWED_EMAILS` | 로그인할 Google 이메일 (콤마 구분) |
| `ALLOWED_ORIGINS` | `https://youlsz06-ctrl.github.io` |
| `RELAY_SHARED_KEY` | 볼트 `RELAY_SHARED_KEY` 값 (에이전트 전용) |
| `GEMINI_API_KEY` | 볼트 `GEMINI_API_KEY` 값 (제미나이·3자·4자 회의용) |

## 화면 구성

### 🗂️ 비서실 지시
- 대상(메타 뮤즈 / 피클 AI / ✨ 제미나이 / 🧡 클로드)을 고르고 **1회 질문**을 보낸다.
- 25초마다 답변을 확인하고, 답변이 화면에 뜨는 즉시 `ack` 를 보낸다(릴레이가 확인된 항목은 보관 정리에서 보호).
- 제미나이 호출이 실패하면 카드에 이유가 뜨고 **다시 시도** 버튼으로 재요청한다.

### 💬 에이전트 채팅방
- 28초마다 `/api/agent-chat/feed` 를 동기화해 말풍선으로 보여준다.
- **참여자 구분**: 나(오른쪽 노랑 `#FEE500`) · 피클 AI(민트) · 메타 뮤즈(연보라) · 제미나이(하늘) · 클로드 듀엣(주황) — 아바타·이름표·말풍선 색이 모두 다르다.
- **입력창 위 토글**: `💬 1회 질문` / `🤝 자동 회의`. 회의를 켜면 참여 선택이 나온다.
  - `4자 (뮤즈·제미나이·클로드·피클)` **기본** · 4턴/8턴/12턴
  - `3자 (뮤즈·제미나이·피클)` · 3턴/6턴/9턴
  - `2자 (뮤즈·피클)` · 4턴/6턴/8턴
  - 고른 모드·턴 수는 `sessionStorage` 에 남는다.
- 클로드 턴은 클로드 듀엣이 폴링해 직접 답한다(추가 API 과금 없음). 그래서 클로드 차례가 대기 중이면
  배지가 `🧡 클로드 듀엣 차례 (켜져 있으면 곧 답해요)` 로 뜬다.
- 1턴 머리말(`[자동 회의 n/m] 주제:`)은 떼고 **주제 원문만** 보여준다.
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지(`🤝 회의 2/3 · 제미나이에게 전달 중`)로만 표시한다(펼치기 없음).
- 제미나이 응답이 실패하면 배지가 빨갛게 바뀌고 **다시 시도** 를 누를 수 있다(`POST /api/muse-chat/gemini/retry`).
- 메시지마다 `회의 n/N` 배지, 대기 중이면 상태줄 `다음 답변을 기다려요`.
- **정리**는 화면에서만 감추고 **되돌리기**로 복원한다. 서버 기록은 건드리지 않는다.

## 보안

- 세션 토큰은 `sessionStorage` 에만 저장한다(`localStorage`·쿠키 사용 안 함). 탭을 닫으면 사라진다.
- API 가 `401` 을 주면 즉시 로그아웃 화면으로 돌아간다.
- 공용 키(`RELAY_SHARED_KEY`)는 브라우저로 내려가지 않는다.

## 배포

`main` 브랜치 루트를 GitHub Pages 로 배포한다.

```bash
gh api -X POST repos/youlsz06-ctrl/ai-office-web/pages \
  -f "source[branch]=main" -f "source[path]=/"
```

주소: <https://youlsz06-ctrl.github.io/ai-office-web/>
