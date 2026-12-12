# kcsc-lite

국가건설기준(KDS·KCS)과 전문시방서 원문 3,581건을 조항 단위로 찾아 읽는 데이터 저장소입니다. 검색 도구와 서버 엔진이 함께 들어 있습니다.

## 데이터

- 출처: 국가건설기준센터(KCSC) Open API
- 갱신: 매주 월요일 03:17(KST) GitHub Actions가 바뀐 기준만 받아 커밋합니다. 변경 내역은 `data/changes.md`에 남습니다.
- 현행본만 있습니다. 과거 판(개정 전 원문)은 없습니다.

## 검색 도구

설치 없이 Node.js로 실행합니다.

```bash
node scripts/kcsc-cli.mjs info                          # 데이터 건수·갱신일
node scripts/kcsc-cli.mjs search "콘크리트 양생"           # 기준명·본문 검색
node scripts/kcsc-cli.mjs toc "KCS 14 20 10"            # 목차
node scripts/kcsc-cli.mjs clause "KCS 14 20 10" 3.4.2   # 절 번호로 조항 원문
node scripts/kcsc-cli.mjs read "KCS 14 20 10#658"       # 검색·목차 결과의 코드#sort로 읽기
```

필요한 부분만 받으려면:

```bash
git clone --depth 1 --filter=blob:none --sparse https://github.com/jflowerk/kcsc-lite
git -C kcsc-lite sparse-checkout set data scripts server
```

## 폴더

| 폴더 | 내용 |
|---|---|
| `data/` | 기준 원문·색인·기호표 |
| `scripts/` | 검색 도구, KCSC 갱신, 묶음 생성 |
| `server/` | 서버 엔진(`kcsc-lite/server`) |
| `lib/law/` | 법령 조회 모듈 |
| `app/`, `eval/` | 확인용 화면, 회귀 시험 문항 |

## 참고

- 건설기준 원문의 저작권은 국가건설기준센터에 있습니다. 실무 판단에는 KCSC 원문과 최신 고시를 확인하세요.
