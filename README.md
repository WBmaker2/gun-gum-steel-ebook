# 총 · 균 · 쇠 전자책

2026 과학 고전 읽기 《총·균·쇠》를 실제 책처럼 넘겨 읽는 웹 전자책이에요.
접속하면 준비된 PDF(`public/ebook.pdf`)를 바로 불러와 펼쳐 보여줘요. 파일을 올리는 화면은 없어요.

## 실행

```
npm install
npm run dev
```

## 책 내용 바꾸기

1. `public/ebook.pdf` 를 새 PDF로 바꿔 주세요.
2. `src/lib/bookInfo.ts` 에서 제목·지은이·기간·단체 이름을 고쳐 주세요.
3. 표지와 뒷표지 문구, 브라우저 탭 제목, 설명도 함께 바뀌어요.

## 배포

main 브랜치에 푸시하면 GitHub Actions가 GitHub Pages로 자동 배포해요.
Settings → Pages → Source: GitHub Actions 로 설정이 필요해요.

## 기능

- PDF 첫 장을 책 표지로 사용 · 3D 책 넘김 · 두 쪽 펼침
- 100%~300% 확대/축소 · 전체화면 · 페이지 번호로 이동
- 책을 내려받는 진행률 표시
- 좁은 화면에서는 한 장씩 보기
- 업데이트 내역 모달
