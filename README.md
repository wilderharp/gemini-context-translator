# Context AI 번역기 (Gemini)

Gemini Interactions API를 사용해 웹페이지의 맥락에 맞춰 번역하는 Chrome 확장 프로그램입니다.

## 주요 기능

- **페이지 번역**: 페이지 제목, 설명, 헤딩 등의 맥락을 반영해 자연스럽게 번역합니다.
- **원문 복원 (롤백)**: 번역된 페이지를 원본 DOM 상태로 되돌립니다.
- **호버 원문 툴팁**: 번역된 문장 위에 커서를 올리면 원문을 팝업으로 표시합니다.
- **코드 및 백틱 보호**: `<pre>`, `<code>`, 코드 에디터 영역과 백틱(`` `ClassName` ``) 내부 내용은 번역하지 않습니다.

## 설치 방법

1. 이 저장소를 클론하거나 ZIP으로 다운로드합니다.
2. Chrome에서 `chrome://extensions` 로 이동합니다.
3. 우측 상단의 **개발자 모드**를 켭니다.
4. **압축해제된 확장 프로그램을 로드합니다**를 클릭하고 이 폴더를 선택합니다.

## 사용 방법

1. [Google AI Studio](https://aistudio.google.com/apikey)에서 Gemini API 키를 발급받습니다.
2. 브라우저 툴바에서 **Context AI 번역기** 아이콘을 클릭합니다.
3. **Gemini API 설정**에 API 키를 입력하고 저장합니다.
4. 모델(기본값: `gemini-4-hydrogen`)과 번역 언어를 선택한 뒤 **페이지 번역**을 클릭합니다.
   - `gemini-4-neon`, `gemini-4-carbon` 모델은 유료 API 플랜 전용입니다.

## 개발 (선택)

UI 스타일을 수정한 경우 Tailwind CSS를 다시 빌드합니다.

```bash
npm install
npm run build:css
npm test
```

## 라이선스

MIT License — 자유롭게 사용, 수정, 재배포할 수 있으며 저작권 표시를 유지해 주세요. 자세한 내용은 [LICENSE](LICENSE)를 참고하세요.
