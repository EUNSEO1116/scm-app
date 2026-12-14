# 기타관리 06 — FBC 품목

## 개요

쿠팡 FBC에 등록된 품목 목록을 구글 스프레드시트에서 가져와 표시하고, FBC 출고내역서 엑셀 업로드로 박스 크기·CBM·박스당 수량을 자동 갱신한다. 발주장부에서 FBC 진행 현황(구매중/작업중/출고중)도 실시간으로 조회한다.

---

## 데이터 소스

| 항목 | 위치 |
|---|---|
| FBC 품목 CSV | 구글 스프레드시트 `1NXhW_gG0b-gXuVqrhbY9ErWi8uO_7pXIy-NTo4FbE1I` / 시트 `FBC 품목` |
| 발주장부 CSV | 같은 스프레드시트 / 시트 `발주장부` |
| 소스 파일 | `src/pages/FbcItems.jsx` |

### FBC 품목 CSV 열 매핑 (`FbcItems.jsx:35-39`)

```js
const COL = {
  optionId: 0,       barcode: 1,         productName: 2,
  optionName: 3,     palletQty: 4,       boxItemQty: 6,
  cbm: 7,            totalCbm: 8,
  boxSize1: 9,       boxSize2: 10,
  palletBoxLimit: 11, palletBoxLimit2: 12,
};
```

| 필드 | 설명 |
|---|---|
| `barcode` | 쿠팡 바코드 (행 식별 키) |
| `palletQty` | 1파레트 물량 |
| `boxItemQty` | 박스당 수량 |
| `cbm` | 박스 1개 CBM |
| `totalCbm` | 총 CBM |
| `boxSize1` / `boxSize2` | 상자 크기 1/2 |
| `palletBoxLimit` | 파레트 박스 제한 (크기1 기준) |
| `palletBoxLimit2` | 파레트 박스 제한 (크기2 기준) |

---

## FBC 진행 현황 분류 (`FbcItems.jsx:149-170`)

발주장부 CSV에서 열 5(`category`) = `'FBC'` 인 행만 필터링 후, CN 상태(열 8)와 출고 상태(열 9)로 분류:

| 버킷 | 조건 |
|---|---|
| `buying` (구매중) | `cnStatus === '업체발송대기'` OR `cnStatus.includes('내륙') && cnStatus.includes('운송')` |
| `working` (작업중) | `cnStatus.includes('CN 창고도착')` OR `cnStatus.includes('작업 대기')` OR `cnStatus.includes('출고 대기')` |
| `shipping` (출고중) | `shipStatus.includes('출고완료')` |

발주장부 열 매핑:

| 열 | 필드 |
|---|---|
| 0 | 발주번호 |
| 1 | 상품명(품목) |
| 2 | SKU |
| 3 | 수량 |
| 5 | 카테고리 (FBC 필터 기준) |
| 8 | CN 상태 |
| 9 | 출고 상태 |
| 18 | 메모 |

---

## 출고내역서 업로드 → 품목 자동 갱신 (`extractFbcInfo`, `FbcItems.jsx:62-117`)

### 1단계 — SKU별 집계

```js
// 헤더 행 탐지: 첫 5행 중 '상자' 또는 '번호' 포함 셀
// 열 구조: 0=박스번호, 2=SKU, 3=상품명, 4=수량, 5=박스규격, 6=CBM
skuMap[sku].boxes.push({ qty, size, cbm });
skuMap[sku].sizes.add(size);
```

### 2단계 — 박스당 수량·CBM 계산 (`FbcItems.jsx:102-115`)

```js
const boxCount   = info.boxes.length;
const totalQty   = info.boxes.reduce((s, b) => s + b.qty, 0);
const boxItemQty = boxCount > 0 ? Math.round(totalQty / boxCount) : 0;
// 박스당 수량 = 총수량 ÷ 박스수 (반올림)

const avgCbm = boxCount > 0
  ? info.boxes.reduce((s, b) => s + b.cbm, 0) / boxCount
  : 0;
// 평균 CBM = 전체 박스 CBM 합 ÷ 박스수
// 소수점 6자리 고정: avgCbm.toFixed(6)

const sizes = [...info.sizes];
result[sku] = {
  boxSize1: sizes[0] || '',
  boxSize2: sizes[1] || '',  // 두 번째 크기 (있는 경우)
  cbm: avgCbm > 0 ? avgCbm.toFixed(6) : '',
  boxItemQty,
};
```

### 3단계 — 기존 품목 병합 (`FbcItems.jsx:193-215`)

- 기존 바코드가 있으면 **업데이트** (boxSize1/2, cbm, boxItemQty 덮어쓰기, `_updated = true`)
- 없으면 **신규 추가** (productName, optionId 등 빈 값으로 생성)

---

## 엑셀 다운로드 (`handleExport`, `FbcItems.jsx:270-312`)

`xlsx-js-style` 라이브러리 사용 (스타일 적용).

출력 헤더:
```
'', '쿠팡바코드', '쿠팡 노출 상품명', '옵션명', '제품 수량', '',
'박스당 수량', 'CBM', '총 CBM', '상자 크기1', '상자 크기2',
'빠레트 박스제한', '크기2 박스제한'
```

- 헤더 행: `bold: true`
- 전체 셀: `font: Arial 10pt`, `alignment: center`
- 숫자 셀 → 문자열로 변환 (`t: 's'`) 후 출력 (서식 호환용)
- 파일명: `FBC_품목.xlsx`

---

## 일괄 수정 모달

선택한 여러 행에 같은 값을 한 번에 적용. 빈 칸으로 두면 해당 항목은 변경하지 않는다.

수정 가능 필드: `palletQty`, `boxItemQty`, `cbm`, `boxSize1`, `boxSize2`, `palletBoxLimit`, `palletBoxLimit2`

```js
// applyEdit (FbcItems.jsx:250-267)
if (editValues.palletQty !== '') updated.palletQty = safeNum(editValues.palletQty);
// ... 각 필드 동일 패턴
updated._updated = true;  // 하이라이트 표시용
```

---

## UI 화면 구성

1. **FBC 진행 현황 카드 4개** — 구매중 / 작업중 / 출고중(입고생성) / FBC 등록 품목 수. 카드 클릭 시 해당 발주 목록 테이블 토글.
2. **필터 바** — 바코드/상품명/옵션명 검색, 출고내역서 업로드, 품목 엑셀 다운로드, 새로고침
3. **품목 테이블** — 체크박스, 쿠팡바코드, 상품명, 옵션명, 1파레트 물량, 박스당 수량, CBM, 상자 크기1/2, 파레트 박스제한1/2
   - 업데이트된 행: 연두색 배경 (`_updated = true`)
   - 선택된 행: 연파랑 배경
4. **수정 모달** — 선택 N개 품목 일괄 수정

---

## 포팅 메모

- **의존 라이브러리**: `xlsx` (파싱), `xlsx-js-style` (스타일 출력)
- 데이터 로컬 저장 없음 — 페이지 로드 시마다 CSV fetch. 오프라인 미지원.
- `safeNum(v)` (`FbcItems.jsx:29-33`): 쉼표 제거 후 `Number()` 변환, NaN이면 0.
- 출고내역서 업로드 후 변경사항은 메모리(state)에만 존재. 엑셀 다운로드 → 스프레드시트에 수동 붙여넣기 하는 워크플로우.
- 발주장부 카테고리 필터는 정확히 `'FBC'` 문자열 비교 (대소문자 구분).
