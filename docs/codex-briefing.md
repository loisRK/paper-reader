# Codex 논문 브리핑 연동

Codex 예약 작업이 이메일 브리핑을 보낼 때, 같은 내용을 JSON 파일로도 남기게 합니다. paper-reader는 그 폴더를 **읽기만** 합니다. 왼쪽 "논문 브리핑" 목록에 날짜별로 보이고, 논문마다 [Zotero에 등록] 버튼이 있습니다. 등록한 뒤에는 "Zotero에서 추가"로 추출하고 요약을 만듭니다.

## 1. paper-reader 설정

`paper-reader.config.json`(git에 올라가지 않음)에 브리핑 폴더를 적습니다. Codex 작업이 쓸 수 있는 폴더여야 합니다(Codex 예약 작업은 자기 작업 폴더 안에만 쓸 수 있습니다).

```json
{
  "briefingDir": "/Users/<me>/Documents/Codex/<작업 폴더>/outputs/briefings"
}
```

설정을 바꾸면 `npm run reader`를 다시 시작하세요.

## 2. Codex 예약 작업 지시문에 붙일 문단

Codex 앱에서 예약 작업의 지시문 맨 끝에 아래 문단을 붙입니다. `<briefingDir>`는 위 설정과 같은 경로로 바꿉니다.

```text
파일 저장(이메일과 별도로 반드시 수행):
- 이메일을 보낸 뒤 같은 브리핑을 JSON 파일로 <briefingDir>/<KST 날짜 YYYY-MM-DD>-codex-briefing.json 에 저장한다. 폴더가 없으면 만든다. 같은 날 파일이 있으면 덮어쓴다.
- 먼저 같은 폴더의 임시 파일(.tmp)에 쓰고, 다 쓴 뒤 최종 이름으로 바꾼다.
- 형식(UTF-8 JSON, 주석 없음):
  {
    "kind": "codex-briefing",
    "version": 1,
    "createdAt": "<ISO 8601, +09:00>",
    "query": "Kubernetes·LLM 저널 논문 브리핑",
    "note": "<선정 수를 줄였다면 그 사유, 없으면 빈 문자열>",
    "questions": ["<연구 질문·가설 후보>", "..."],
    "papers": [
      {
        "n": 1,
        "title": "<논문 제목 원문>",
        "authors": ["<이름 성>", "..."],
        "journal": "<저널명>",
        "publicationDate": "<YYYY-MM-DD 또는 YYYY>",
        "doi": "<10.으로 시작하는 DOI, 없으면 빈 문자열>",
        "issn": ["<ISSN>"],
        "oaPdfUrl": "<공식 출처의 OA PDF URL, 없거나 구독 논문이면 null>",
        "summaryKo": "<이메일의 2~3문장 한국어 초록 요약>",
        "methodsResults": "<핵심 방법·결과>",
        "implications": "<SaaS 인프라 운영 연구의 시사점>",
        "topic": "<최우선 주제 1·2·3 중 해당 주제 이름>",
        "indexing": "<확인한 지표만: 예) SCIE · Q1, 확인 못 했으면 '확인 못함'>",
        "access": "<OA 또는 구독>"
      }
    ]
  }
- 이메일에 실은 논문만 같은 순서로 넣는다. 확인하지 못한 값은 지어내지 말고 빈 문자열(oaPdfUrl은 null)로 둔다.
```

## 3. 필드 규칙 (앱이 읽는 방식)

- `kind`가 `"codex-briefing"`이어야 브리핑으로 읽습니다.
- `title`이 없는 논문은 건너뜁니다. `n`이 겹치거나 정수가 아니면 1부터 다시 매깁니다.
- `doi`는 `https://doi.org/…` 형태여도 됩니다(앱이 DOI만 남김). DOI가 없으면 [Zotero에 등록] 버튼이 나오지 않습니다.
- `oaPdfUrl`이 있으면 Zotero 등록 때 그 PDF를 첨부하도록 요청합니다. Springer·Frontiers 등은 프로그램의 PDF 다운로드를 막아 링크만 남는 경우가 많습니다. 그때는 Zotero에서 항목을 우클릭해 **Find Full Text**(Zotero 6: 사용 가능한 PDF 찾기)를 누르면 OA PDF를 받아 옵니다. 구독 논문은 PDF를 직접 끌어다 붙입니다. PDF가 붙으면 브리핑 화면의 [paper-reader로 가져오기]를 누릅니다.
- 그 밖의 필드는 무시합니다. 긴 글은 화면에 맞게 잘립니다.
- 같은 이름의 파일이 `digests/_search/`에도 있으면 그쪽을 먼저 읽습니다.

CLI로도 등록할 수 있습니다: `npm run register -- 2026-12-05-codex-briefing 1 3`
