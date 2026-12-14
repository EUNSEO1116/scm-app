# 기타관리 04 — FBC 비용 계산기

## 개요

FBC 발송 서류(엑셀)를 업로드하면 **일반 배송 비용 vs FBC 배송 비용**을 비교 계산하고, 절감액을 절감 대시보드에 저장한다. 엑셀의 각 시트가 하나의 "묶음(Bundle)"으로 처리된다.

---

## 데이터 소스

| 항목 | 위치 |
|---|---|
| 절감 이력 | DB store `fbc_savings` + `localStorage['fbc_savings_history']` |
| 파레트 크기 설정 | DB store `fbc_pallet_sizes` |
| 소스 파일 | `src/pages/FbcCalculator.jsx` |

---

## 상수 정의 (`FbcCalculator.jsx:7-24`)

```js
const PALLET_WORK_COST = 35000;          // 파레트 1개당 작업비 (원)

// 기존 밀크런 비용 (파레트 수 → 원)
const MILKRUN_COSTS = { 1: 28380, 2: 56760, 3: 80883, 4: 96492 };

// OVER 사이즈 밀크런 비용
const MILKRUN_OVER_COSTS = { 1: 46090, 2: 92180, 3: 138270 };

// 차량 옵션 (id, 이름, 최대 CBM, 비용)
const TRUCKS = [
  { id: 'truck1t',  name: '1톤',       maxCbm: 6,  cost: 60000  },
  { id: 'truck14t', name: '1.4톤',     maxCbm: 7,  cost: 70000  },
  { id: 'truck25t', name: '2.5톤',     maxCbm: 12, cost: 100000 },
  { id: 'truck35t', name: '3.5톤',     maxCbm: 13, cost: 130000 },
  { id: 'truck35l', name: '3.5톤 장축',maxCbm: 15, cost: 150000 },
];

// 기본 박스 크기별 파레트 적재 수
const DEFAULT_PALLET_SIZES = [
  { size: '60.0*50.0*40.0', boxesPerPallet: 12 },
  { size: '57.0*45.0*37.0', boxesPerPallet: 16 },
  { size: '50.0*40.0*30.0', boxesPerPallet: 16 },
  { size: '40.0*30.0*30.0', boxesPerPallet: 22 },
  { size: '72.0*55.0*30.0', boxesPerPallet: 12 },
  { size: '62.0*32.0*47.0', boxesPerPallet: 12 },
];
```

---

## 엑셀 파싱 (`parseWorkbook`, `FbcCalculator.jsx:83-179`)

### 헤더 행 탐지

첫 5행을 스캔하여 "상자" 또는 "번호"가 포함된 셀을 헤더 행으로 인식.

### 열 구조 (헤더 행 기준)

| 열 인덱스 | 내용 |
|---|---|
| 0 | 박스번호 |
| 2 | SKU |
| 3 | 상품명 |
| 4 | 수량(qty) |
| 5 | 박스규격(sizeRaw) |
| 6 | CBM |

### 색상 그룹 감지 (`FbcCalculator.jsx:132-136`)

박스번호 셀(열 0) → SKU 셀(열 2) → 상품명 셀(열 3) 순으로 셀 배경색 RGB를 추출한다.

```js
const color = getCellColor(sheet, r, 0) ||
              getCellColor(sheet, r, 2) ||
              getCellColor(sheet, r, 3);
```

색상이 존재하면 `colorGroups[color]++` 로 집계.

### 박스 규격 정규화

```js
const size = sizeRaw.replace(/\s+/g, ''); // 공백 제거
```

새로운 크기 발견 시 `additionalSizes`에 추가 (기본 `boxesPerPallet: 12`).

---

## 비용 계산 로직 (`calcCosts`, `FbcCalculator.jsx:182-248`)

### 일반 배송 비용

```
truckCost     = truck.cost × truckCount
deliveryCost  = totalBoxes × deliveryCostPerBox
handlingCost  = isParcel ? totalBoxes × 3000 : 0

normalTotal = truckCost + deliveryCost + handlingCost
```

**택배비 모드 판별** (`FbcCalculator.jsx:188`):
```js
const isParcel = deliveryCostPerBox === 18000;
// isParcel=true 이면 truckCost=0, handlingCost=totalBoxes×3000 추가
// isParcel=false 이면 차량 선택 비용 적용
```

**차량 선택** (`selectTruck`, `FbcCalculator.jsx:39-46`):
```js
// CBM이 맞는 가장 작은 차량 1대 선택
const fit = trucks.sort(maxCbm 오름차순).find(t => cbm <= t.maxCbm);
// 없으면 최대 차량 × 대수
const count = Math.ceil(cbm / largest.maxCbm);
```

### FBC 배송 비용

#### 파레트 수 계산 (두 가지 경로)

**경로 A — 색상 그룹이 감지된 경우** (`FbcCalculator.jsx:207-213`):
```
totalPallets = Object.keys(colorGroups).length  // 색상 1개 = 파레트 1개
```

**경로 B — 색상 그룹 없는 경우** (`FbcCalculator.jsx:214-230`):
```
// 박스 크기별로 그룹화
// palletSizes 테이블에서 해당 크기의 boxesPerPallet 조회 (없으면 12)
pallets = Math.ceil(boxCount / perPallet)
totalPallets = 각 크기별 pallets 합산
```

#### 밀크런 비용 (`calcMilkrun`, `FbcCalculator.jsx:48-58`)

**기존 밀크런 (normal)**:
```
파레트 수 ≤ 4 → MILKRUN_COSTS[pallets]
파레트 수 > 4 → round(MILKRUN_COSTS[4] / 4 × pallets)
             = round(96492 / 4 × pallets)
             = round(24123 × pallets)
```

**OVER 사이즈 (over)**:
```
파레트 수 ≤ 3 → MILKRUN_OVER_COSTS[pallets]
파레트 수 > 3 → round(MILKRUN_OVER_COSTS[3] / 3 × pallets)
             = round(138270 / 3 × pallets)
             = round(46090 × pallets)
```

#### FBC 합계
```
palletWorkCost = totalPallets × 35000
milkrunCost    = calcMilkrun(totalPallets, milkrunType)
fbcTotal       = milkrunCost + palletWorkCost
```

### 절감액
```
diff = normalTotal - fbcTotal
// diff > 0 → FBC가 더 저렴 (절감)
// diff < 0 → 일반 배송이 더 저렴
```

### 절감률 (UI 표시)
```
절감률 = abs(round(diff / normalTotal × 100)) %
```

---

## 여러 묶음(Bundle) 합계 (`FbcCalculator.jsx:320-349`)

```
totalNormal = 각 Bundle normal.total 합산
totalFbc    = 각 Bundle fbc.total 합산
diff        = totalNormal - totalFbc
```

`__total__` 키에 합계 결과를 추가로 저장.

---

## 파레트 수 수동 조정 (`updatePalletCount`, `FbcCalculator.jsx:356-398`)

파레트 상세 테이블에서 각 행의 파레트 수를 직접 수정하면:

```
totalPallets = palletDetails.map(d.pallets).reduce(합산)
milkrunCost  = calcMilkrun(totalPallets, milkrunType)
palletWorkCost = totalPallets × 35000
fbc.total    = milkrunCost + palletWorkCost
diff         = normal.total - fbc.total
```

다중 묶음 화면에서는 `__total__` 도 연동 재계산.

---

## 절감 이력 저장 (`handleSaveHistory`, `FbcCalculator.jsx:400-426`)

파일명에서 날짜 추출 (`parseDateFromFilename`, `FbcCalculator.jsx:71-80`):
```js
// 파일명 패턴: 두 대문자 + 6자리 숫자 (YYMMDD)
// 예: AB261201.xlsx → 2026-12-01
const m = name.match(/[A-Z]{2}(\d{6})/);
const year = yy + 2000;
```

저장 형식:
```js
{
  id, date, fileName, bundleName,
  totalBoxes, totalCbm,
  normalTotal, fbcTotal, savings: diff,
  detail: { normal, fbc, diff },
}
```

---

## UI 화면 구성 (5단계)

1. **① 서류 업로드** — xlsx 드래그&드롭 또는 클릭
2. **② 서류 분석 결과** — 묶음 탭 선택, 총 박스/CBM/수량/SKU/색상그룹 요약, 색상 범례, 상품 테이블
3. **③ 비용 단가 설정** — 차량 비용 편집 테이블, 밀크런 유형 선택, 택배비 선택(5000/18000원)
4. **④ 박스 크기별 파레트 적재 설정** — 크기-박스수/파레트 테이블, 행 추가/삭제
5. **⑤ 비용 비교 결과** — 절감 배너, 일반/FBC 비용 카드, 파레트 상세 테이블(수동 조정 가능), [기록 저장] 버튼

---

## 입출력 예시

**입력**: 박스 50개, totalCBM 3.5㎥, 색상 그룹 2개, 택배비 5000원/박스, 기존 밀크런

| 구분 | 계산 | 금액 |
|---|---|---|
| 일반 배송 | 차량 1톤(3.5㎥≤6㎥) 60,000 + 50박스×5,000 | 310,000원 |
| FBC 밀크런 | 색상 2그룹 → 파레트 2개, MILKRUN_COSTS[2]=56,760 | 56,760원 |
| FBC 작업비 | 2파레트 × 35,000 | 70,000원 |
| FBC 합계 | 56,760 + 70,000 | 126,760원 |
| **절감액** | 310,000 − 126,760 | **183,240원 (59%)** |

---

## 포팅 메모

- **의존 util**: `src/utils/dbApi.js`, `xlsx` 라이브러리 (`cellStyles: true` 옵션 필수 — 색상 감지용)
- 파레트 크기 설정은 DB store `fbc_pallet_sizes`에 영구 저장. 엑셀 업로드 시 새 크기 자동 추가.
- 차량 비용은 UI에서 직접 편집 가능하나 세션 종료 시 초기화됨 (DB 저장 없음).
- 색상 감지는 `cellStyles: true` XLSX 파싱 옵션에 의존. xlsx-style 없이 일반 xlsx로도 동작하나 파레트 수가 색상 대신 박스 크기 기준으로 계산됨.
- 절감 이력은 `fbc_savings` store와 localStorage 양쪽에 저장되며, Dashboard.jsx가 같은 키를 읽는다.
