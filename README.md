# Paper Reader

논문을 **훑고 → 근거와 함께 읽고 → 내 노트로 쌓는** 로컬 연구 도구입니다.
요약은 이미 쓰고 있는 AI 코딩 도구(Claude Code · Codex)가 쓰고, 논문은 Zotero에, 노트는 Obsidian에 쌓입니다.

## 왜 만들었나

연구 주제를 찾는 단계에서는 **많이 훑고, 고른 논문을 정확히 이해하고, 나중에 다시 꺼내 쓸 수 있게 쌓는 것**이 중요합니다. 상용 요약 도구와 다른 점은 네 가지입니다.

- **근거가 붙은 요약**: 카드의 모든 주장에 원문 문장이 연결됩니다. 근거 없는 주장은 자동으로 걸러집니다.
- **AI의 말과 논문의 말을 구분**: AI의 풀이·예시는 [AI 해설] 칸에만 따로 표시됩니다.
- **내 취향대로 요약**: [마이 스타일]에 "수식은 단계별로 풀어 줘" 같은 지시를 적으면 반영됩니다.
- **내 도구에 쌓임**: 데이터는 내 컴퓨터, 내 Zotero, 내 Obsidian에 남습니다.

## 구조

```mermaid
flowchart LR
  CX["Codex 예약 브리핑"] -->|JSON| APP
  subgraph APP["paper-reader (로컬 서버 + 읽기 앱)"]
    EX["PDF 추출"] --> SUM["AI 요약 + 검증"] --> READ["카드 · PDF · 하이라이트"]
  end
  Z["Zotero"] <-->|논문 · PDF · 주석| APP
  AI["Claude Code / Codex"] <-->|요약 작성| SUM
  APP -->|논문 노트 · 요약 노트| OB["Obsidian"]
```

| 구성 | 위치 | 역할 |
|---|---|---|
| 읽기 앱 | `src/reader/public/` | 논문 목록 · 브리핑 · 카드 요약 · PDF |
| 로컬 서버 | `src/reader/server.mjs` | `127.0.0.1:5173`, Zotero · AI 도구 · Obsidian 연동 |
| PDF 추출 | `extract/` (Python) | PDF → 문장 ID(`p3-s12`)가 붙은 `source.json` |
| 요약 | `src/agent/`, `prompts/digest.md` | AI 도구를 격리된 폴더에서 실행, 결과 검증 후 저장 |

## 사용 흐름

1. **브리핑 보기**: 첫 화면 아래 "논문 브리핑"에서 날짜를 엽니다.
2. **Zotero에 등록**: 관심 논문의 [Zotero에 등록]을 누릅니다. PDF가 안 붙으면 Zotero에서 항목 우클릭 → **Find Full Text**를 누릅니다.
3. **가져오기**: [paper-reader로 가져오기]를 누릅니다. 브리핑 밖의 논문은 왼쪽 "Zotero에서 추가"에 DOI나 citekey를 넣습니다.
4. **요약**: 논문 목록에서 [요약 만들기]를 누릅니다. 사용할 AI 도구는 왼쪽 "AI 도구"에서 고릅니다.
5. **읽기**: 카드 → 근거 문장 → PDF 순으로 읽으며 하이라이트와 메모를 남깁니다. 메모는 Zotero에도 저장됩니다.
6. **쌓기**: [Obsidian으로 보내기]를 누르면 내 하이라이트를 담은 **논문 노트**와 AI 요약을 담은 **요약 노트**가 만들어집니다.

> 💡 요약 취향은 첫 화면 **[마이 스타일]**에서 바꿉니다. 예시: [`data/my-style.md.example`](data/my-style.md.example)

## 더 보기

- [상세 가이드](docs/guide.md): AI 도구 실행 방식, Zotero 메모 동기화, Obsidian 노트 규칙, CLI 명령, 한계
- [Codex 브리핑 연동](docs/codex-briefing.md): 예약 작업 지시문과 JSON 형식

## 설치

**필요한 것**: Node.js 22+, Python 3.10+, Zotero 7+(메모 동기화는 10+), Claude Code 또는 Codex, macOS·Linux

```bash
git clone https://github.com/loisRK/paper-reader.git && cd paper-reader
python3 -m venv .venv && .venv/bin/pip install -r extract/requirements.txt
cp paper-reader.config.example.json paper-reader.config.json
npm run reader   # → http://127.0.0.1:5173
```

- npm 패키지는 없어서 `npm install`이 필요 없습니다.
- Zotero에서 **설정 → 고급 → "이 컴퓨터의 다른 애플리케이션이 Zotero와 통신하도록 허용"**을 켭니다.
- 브리핑을 쓰려면 `paper-reader.config.json`의 `briefingDir`에 Codex 브리핑 폴더를 적습니다. 나머지 설정은 [상세 가이드](docs/guide.md#설정)를 참고하세요.

---

[MIT](LICENSE) · 포함 라이브러리: [PDF.js](https://github.com/mozilla/pdf.js) 6.5.438(Apache-2.0), [KaTeX](https://github.com/KaTeX/KaTeX) 0.19.1(MIT), 각 `vendor/` 폴더의 `LICENSE` 참고
