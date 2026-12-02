// 계약서 데이터 모델 / 기본값 / 자동계산
// 금액 단위는 '만원' (원본 양식의 우측 '만원' 열과 동일)

export const SUPPLIER = {
  company: '주식회사 세움 디자인하우징',
  bizNo: '587-81-03537',
  ceo: '김민석',
  bankAccount: '332-910069-81104 하나은행',
  sealImage: '/img/seal.png', // 공급자(대표) 법인 인감 이미지 경로 (없으면 '(인)' 표시)
  logoImage: '/img/logo.png', // 계약서 상단 로고 이미지 경로 (없으면 'SEUM' 글씨 표시)
};

// 영업 진행상태(가망건 → … → 납품완료). '확정' 잠금·봉인과는 별개의 관리용 라벨.
// key는 저장값(변경 시 기존 데이터 호환 주의), label은 화면 표시. 순서 = 진행 단계 순서.
// hidden:true 는 드롭다운 선택지에서 숨김(기존 데이터 호환용으로 키는 유지)
export const STAGES = [
  { key: 'prospect', label: '가망건', hidden: true },
  { key: 'negotiating', label: '협의중' },
  { key: 'deposit_wait', label: '계약금 대기' },
  { key: 'deposit_partial', label: '가계약금' },
  { key: 'completed', label: '계약완료' },
  { key: 'design_3d', label: '3D도면 작업중', hidden: true },
  { key: 'production', label: '제작중', hidden: true },
  { key: 'installing', label: '설치·시공중' },
  { key: 'delivered', label: '납품완료' },
  { key: 'canceled', label: '취소' },
];
export const DEFAULT_STAGE = 'negotiating';

// 전시장 목록 (계약서 작성 시 드롭다운 선택지)
export const SHOWROOMS = ['서울마곡지사', '본사 전시장', '1전시장', '강화전시장', '안동전시장', '광주전시장'];
export function stageLabel(key) {
  return (STAGES.find((s) => s.key === key) || {}).label || '협의중';
}
// 구버전(진행상태 없음) 보정: 확정건은 계약완료, 그 외는 협의중으로 추정
export function normalizeStage(contract) {
  if (!STAGES.some((s) => s.key === contract.stage)) {
    contract.stage = contract.status === 'confirmed' ? 'completed' : DEFAULT_STAGE;
  }
  return contract.stage;
}

// 이동 설치비 요금표 — 종류 × 거리구간 (+ 일반트럭 추가요금). 금액 단위: 만원
// 구간/금액을 여기서 수정하면 화면·계산에 바로 반영됩니다.
export const MOVE_OPTIONS = {
  categories: [
    {
      key: 'farm', label: '농막', truck: true,
      tiers: [
        { label: '100km 미만', base: 220, truckAdd: 60, lowbedAdd: 120 },
        { label: '200km 미만', base: 260, truckAdd: 80, lowbedAdd: 150 },
        { label: '200km 이상', base: 290, truckAdd: 100, lowbedAdd: 180 },
      ],
    },
    {
      key: 'stay35', label: '체류형쉼터·이동식주택 (높이 3.5m 이하)', truck: true,
      tiers: [
        { label: '100km 미만', base: 260, truckAdd: 60, lowbedAdd: 120 },
        { label: '200km 미만', base: 350, truckAdd: 80, lowbedAdd: 150 },
        { label: '200km 이상', base: 400, truckAdd: 100, lowbedAdd: 180 },
      ],
    },
    {
      key: 'stay40', label: '체류형쉼터·이동식주택 (높이 3.5~4m)', truck: true,
      tiers: [
        { label: '100km 미만', base: 390, truckAdd: 60, lowbedAdd: 120 },
        { label: '200km 미만', base: 430, truckAdd: 80, lowbedAdd: 150 },
        { label: '200km 이상', base: 470, truckAdd: 100, lowbedAdd: 180 },
      ],
    },
  ],
};

// 이동 설치비 항목의 선택값(종류·거리·트럭)으로 금액(만원) 계산. 미선택이면 '' 반환
// 일반트럭 추가 수량 (0~5) — 구버전 boolean(truck) 호환
export function moveTruckQty(item) {
  const raw = item.truckQty != null ? item.truckQty : (item.truck ? 1 : 0);
  return Math.max(0, Math.min(5, Math.floor(Number(raw) || 0)));
}
// 저상용 트럭 추가 수량 (0~5)
export function moveLowbedQty(item) {
  return Math.max(0, Math.min(5, Math.floor(Number(item.lowbedQty) || 0)));
}

export function computeMoveFee(item) {
  const cat = MOVE_OPTIONS.categories.find((c) => c.key === item.moveCategory);
  if (!cat) return '';
  const tier = cat.tiers.find((t) => t.label === item.tier);
  if (!tier) return '';
  let amt = tier.base;
  if (cat.truck) amt += (tier.truckAdd || 0) * moveTruckQty(item);   // 일반트럭 1대당 추가요금 × 대수
  amt += (tier.lowbedAdd || 0) * moveLowbedQty(item);                // 저상용 트럭 1대당 추가요금 × 대수
  return amt;
}

// 주문내용 8개 항목 (원본 양식 단가 그대로) — unit: '평당' | '정액' | '거리'
export function defaultItems() {
  return [
    { no: '1', name: '<인허가> 토목설계', unit: '정액', unitPrice: 450, area: '', amount: '', note: '도서지역·임야 추가금 나올 수 있음 · 감리선정비 별도 · 인허가 기간 약 1~3개월 소요' },
    { no: '1', name: '<인허가> 건축설계', unit: '정액', unitPrice: 450, area: '', amount: '', note: '' },
    { no: '2', name: '약식 기초공사(평당)', unit: '평당', priceRule: 'foundation', priceLabel: '13평↓ 140 / 13평↑ 110', unitPrice: '', area: '', amount: '', note: '약식기초 200T+300T 합 500T · 동결심도기초 평당 160만원(700T+400T 합 1100T)' },
    { no: '3', name: '건물건축비(평당)', unit: '평당', priceRule: 'building', priceEditable: true, unitPrice: '', area: '', amount: '', note: '24평↓ 400 / 24평↑ 370 (단가가 다른 경우 평당 단가를 직접 입력)' },
    { no: '4', name: '현장 시공비(평당)', unit: '평당', unitPrice: 80, area: '', amount: '', note: '현장시공시 처마 (최대 400mm까지 가능)' },
    { no: '5', name: '이동 설치비', unit: '거리', unitPrice: '', area: '', amount: '', moveCategory: '', tier: '', truckQty: 0, lowbedQty: 0, note: '트럭+크레인(25톤기준) 또는 지게차 + 주춧돌 포함 (현장상황에 따른 추가금 있음)' },
    { no: '6', name: '포치(평당)', unit: '평당', unitPrice: 230, area: '', amount: '', note: '아연각관+합성데크판 사용(방부목X) · 포치시공 범위(기둥·지붕·바닥·하부3면 사이딩마감)' },
    { no: '', name: '데크(평당)', unit: '평당', unitPrice: 85, area: '', amount: '', note: '합성데크판 사용(방부목X)' },
    { no: '', name: '데크+핸드레일+LED등 포함(평당)', unit: '평당', unitPrice: 98, area: '', amount: '', note: '' },
    { no: '7', name: '썬룸(평당)', unit: '평당', key: 'sunroom', unitPrice: 350, area: '', amount: '', note: '3면 하이샤시·외장 포함 · 썬룸은 하부3면 사이딩 마감 · 폴딩도어는 추가금 발생(방충망 포함, m당 90만원)' },
    { no: '', name: '└ 썬룸 약식기초(300T)', unit: '정액', key: 'sunroomFoundation', priceRule: 'sunroomFoundation', priceLabel: '평당 65만원', unitPrice: '', area: '', amount: '', note: '썬룸 선택(면적 입력) 시 자동 적용 · 300T' },
    { no: '8', name: '습식난방 가스/기름(평당)', unit: '평당', priceRule: 'heating', priceLabel: '10~15평 600 / 16~22평 700 / 23~30평 800', unitPrice: '', area: '', amount: '', note: '토목공사,정화조,야외수도,우수맨홀은 현장답사하여 건축주와 협의 후 진행' },
  ];
}

// 서비스·기타 내용 기본값 — 전시모델 기준 시공 원칙 문구 포함(그 외 추가 내용은 자유 기입)
export function defaultExtraNotes() {
  return '본 계약은 ㈜세움디자인하우징 (___)평형 전시모델을 기준으로 시공함을 원칙으로 한다. 다만 자재의 단종·수급 불가 등 부득이한 사유가 있는 경우, 전시모델과 동등하거나 그 이상의 품질·사양을 가진 제품으로 대체할 수 있으며, 이 경우 건축주에게 사전에 통지하고 협의한다.';
}

// 약관 (원본 양식 그대로)
export function defaultTerms() {
  return [
    '건축주 신청사항 - 전기계량기 신청(전기업자) / 수도계량기 신청(상수도사업소)',
    '현장 설치 제작시 전기, 용수 등은 건축주가 제공함.',
    '현장상황에 차량 진입 불가 시 추가금 발생할 수 있음.',
    '본 계약은 쌍방합의 하에 진행하며 공급자가 해지할 경우 계약금의 배액 배상하고, 계약자가 해지할 경우 계약금은 포기한다.',
    "모든 계약은 건축주와의 충분한 상담 후 계약이며 '주문제작' 상품으로 제작이 시작된 이후에는 제품의 특성상 변경 및 취소가 불가하며 기 납입 계약금은 반환하지 않음.",
    '계약 이후 천재지변에 의한 제작·시공·출고 지연시 계약파기의 원인이 되지 않음.',
    '진행시 관공서 승인 지연에 의한 준공허가 지연이 발생할 수 있음.',
    '외부 인입비용 별도(전기, 가스, 수도 기타 등의 비용)는 건축주가 부담함.',
    '제세공과금(특별경비, 산재보험료, 현장관리인 선정비용) 별도. (약 200만원)',
    '모델하우스, 홍보물(유튜브·SNS 등)의 이미지·색상·마감재는 참고용이며, 자재수급 및 생산사정에 따라 동등 품질의 대체 자재가 적용될 수 있습니다.',
    'A/S 기간 - 준공서류 전달완료(이동설치시는 출고일로부터) 24개월 (건축주 사용상 부주의에 의한 하자는 제외)',
  ];
}

export function emptyContract() {
  const today = new Date();
  return {
    contractNo: '',
    status: 'draft',
    payPlan: PAY_PLAN_CURRENT, // 결제 조건(중도금 시점·비율) — 작성 시점 조건을 기록
    modelId: '',    // 적용 모델 네이밍(stay19 등) — 없으면 통합(전체 옵션)
    modelName: '',  // 적용 모델 표시명
    stage: DEFAULT_STAGE, // 영업 진행상태 (가망건/협의중/계약완료) — '확정' 잠금과 별개
    contractDate: `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`,
    siteAddress: '',
    showroom: '',     // 전시장 (목록 분류·관리용)
    salesperson: '',  // 영업사원 (목록 분류·관리용)
    memo: '',         // 직원 메모 (목록에서 자유 입력 — 인쇄·봉인 제외)
    items: defaultItems(),
    extraCosts: [], // 기타 비용(어닝 등 추가 옵션) — { name, amount } 목록
    terms: defaultTerms(),
    extraNotes: defaultExtraNotes(), // 약관 위 자유 기입란 (추가 계약 내용)
    amounts: {
      supplyManual: '',  // 제품공급가 직접 입력 (비우면 항목 합계 사용)
      itemsSupply: 0,    // 우측 항목 금액 합계 (참고/플레이스홀더용)
      productSupply: 0,  // 제품공급가 (직접입력 우선, 없으면 항목 합계)
      vat: 0,            // 부가세 (자동)
      productTotal: 0,   // 제품 합계 (자동)
      downPayment: 0,    // 계약금 (총액 10%, 자동)
      interim1: 0,       // 중도금1 (총액 30%, 기초공사 시작 전)
      interim2: 0,       // 중도금2 (총액 45%, 철골·지붕·외장공사 시작 전)
      interim3: 0,       // 중도금3 (총액 12%, 내장공사 시작 전)
      balance: 0,        // 잔금 (나머지 3%, 자동)
      payManual: false,  // 결제 스케줄 수동 조정 여부 (true면 자동 배분 건너뜀)
    },
    client: {
      name: '',
      birth: '',
      phone: '',
      address: '',
    },
    // 전자 서명 (캔버스로 그린 PNG data URL + 서명 시각 + 서명 기기)
    signatures: {
      supplier: { image: '', signedAt: '', agent: '' }, // 공급자(대표) — 법인 인감 도장
      approval: { image: '', signedAt: '', agent: '' },  // 대표이사 승인 전자서명
      client: { image: '', signedAt: '', agent: '' },   // 계약자(건축주)
    },
    // 무결성 봉인 (확정 시 계약 내용+서명의 해시를 기록 → 이후 변경 여부 검증)
    integrity: { hash: '', sealedAt: '', agent: '' },
    // 신분증 첨부 (계약금 입금 고객의 신분증 사진/스캔 — 내부 보관용, 인쇄 제외)
    idCards: [], // { image(dataURL), label, uploadedAt } 목록
    idCount: 0,  // 목록 표시용 첨부 매수 (idCards.length 미러)
    // 협의도면 첨부 (평면도 등 협의 도면 이미지·PDF — 내부 보관용, 인쇄 제외)
    drawings: [],    // { data(dataURL), name, kind('image'|'file'), label, uploadedAt } 목록
    drawingCount: 0, // 목록 표시용 첨부 매수 (drawings.length 미러)
    // 추가 사항·변경 이력 (추가 계약금·시공 변경 등) — 확정 후에도 append 가능, 봉인 해시 제외
    history: [],     // { at(ISO), by(작성자), text } 목록
  };
}

// 목록 맨 아래에 항상 노출되는 예시(샘플) 계약서.
// 실제 DB에 저장되지 않는 참고용 양식으로, 열어서 내용을 확인하거나 그대로 저장해 새 계약서로 활용할 수 있습니다.
export const SAMPLE_ID = 'sample';

export function sampleContract() {
  const c = emptyContract();
  c.contractNo = '샘플';
  c.status = 'draft';
  c.stage = 'negotiating';
  c.contractDate = '2026-06-01';
  c.siteAddress = '경기도 화성시 향남읍 예시로 123';
  c.showroom = '본점';
  c.salesperson = '샘플';
  c.client = {
    name: '김세움(샘플)',
    birth: '1980-01-01',
    phone: '010-1234-5678',
    address: '경기도 화성시 향남읍 예시로 123',
  };
  // 평당 항목 몇 개에 평수를 채워 합계가 계산되도록 예시값 입력
  const setArea = (match, area) => { const it = c.items.find((x) => x.name.includes(match)); if (it) it.area = area; };
  setArea('건물건축비', 12);
  setArea('약식 기초공사', 12);
  setArea('현장 시공비', 12);
  setArea('데크(평당)', 6);
  recalc(c);
  return c;
}

// 목록 표시용 샘플 행(메타데이터). 실제 계약서 행과 동일한 형태로 맨 아래에 렌더링됩니다.
export function sampleListRow() {
  const c = sampleContract();
  return {
    id: SAMPLE_ID,
    contract_no: c.contractNo,
    showroom: c.showroom,
    salesperson: c.salesperson,
    client_name: c.client.name,
    site_address: c.siteAddress,
    total_amount: c.amounts.productTotal,
    contract_date: c.contractDate,
    status: c.status,
    stage: c.stage,
    updated_at: '',
    is_sample: true,
  };
}

// ──────────────────────────────────────────────────────────────
// 고객 맞춤형 주택 계약서 (두 번째 양식) — 기본 계약서와 별개로 함께 사용
//  · 건물건축비: 13~19평 평당 290 / 20평 이상 평당 280 (기본주택 사양 포함)
//  · 외장재·난방·바닥재·창호·가구·벽지는 '추가 선택 옵션'에서 고른 것만 금액 반영
//  · contract.template === 'custom' 으로 구분 (기존 계약에는 이 필드가 없음 → 기본 양식)
export const CUSTOM_TEMPLATE = 'custom';
export const CUSTOM_MODEL = { id: 'custom', showroom: '', name: '고객 맞춤형', category: '고객 맞춤형 주택', area: 0, startPrice: 0 };
export const isCustom = (c) => !!c && c.template === CUSTOM_TEMPLATE;

// 추가 선택 옵션 묶음 (표시 순서 = 배열 순서)
// ※ 묶음 번호(1. 2. …)는 화면에서 표시되는 묶음 순서대로 자동으로 붙음
export const CUSTOM_GROUPS = [
  { key: 'exterior', label: '외장재' },
  { key: 'floor', label: '바닥 난방 + 바닥재' },
  { key: 'window', label: '창호 (변경 시)', desc: '내부 백색·외부 흑색 · 유리 24mm 페어 로이 아르곤가스 충진 브론즈 유리' },
  { key: 'furniture', label: '싱크대 · 가구', desc: '하이그로시 유광·무광 색상 선택 가능' },
  { key: 'wallpaper', label: '내부 벽지' },
  { key: 'artwall', label: '아트월' },
  { key: 'bath', label: '욕실 천정' },
  { key: 'entry', label: '현관 입구' },
  { key: 'door', label: '내부 문', desc: '내부 여닫이 목문 기본 포함' },
  { key: 'gable', label: '거실·주방 박공천정' },
  { key: 'floorpanel', label: '바닥 판넬' },
  { key: 'extdoor', label: '외부 문' },
  { key: 'screen', label: '현관 방충망' },
  { key: 'awning', label: '어닝' },
  { key: 'boiler', label: '보일러실' },
  { key: 'toilet', label: '화장실 · 욕실' },
  { key: 'elec', label: '외부 CCTV · 전기 · 조명' },
  { key: 'aircon', label: '시스템 냉·난방기' },
];

// 옵션 단가표 — [묶음, 항목명, 단위(평|m|개|정액), 단가(만원), 비고]
// ※ 단가 변경은 이 표만 고치면 새 계약에 반영됩니다(이미 저장된 계약은 소급 변경 안 됨).
const CUSTOM_OPTION_TABLE = [
  ['exterior', '스마트사이딩', '평', 60, '페인트 도장공사 포함'],
  ['exterior', '메탈사이딩 (2세대 ROSER 제품)', '평', 60, ''],
  ['exterior', '메탈사이딩 (3세대 국산 IM SIDING 제품)', '평', 75, ''],
  ['exterior', '디자인 루바강판', '평', 85, '소·중·대골 선택 가능'],
  ['exterior', '세라믹 사이딩 16T', '평', 95, ''],
  ['exterior', '하이클래딩', '평', 95, ''],
  ['exterior', '롱브릭 파벽공사', '평', 105, ''],
  ['exterior', '일반 파벽공사', '평', 102, ''],
  ['exterior', '스타코 외장공사', '평', 98, ''],
  ['floor', '전기 온돌판넬', '평', 15, '조절기 포함'],
  ['floor', '수상한 난방', '평', 30, '보일러 기계 포함'],
  ['floor', '탄소난방', '평', 30, '조절기 포함'],
  ['floor', '습식 보일러', 'heating', '', '기계 포함 · 토목공사,정화조,야외수도,우수맨홀은 현장답사하여 건축주와 협의 후 진행'],
  ['floor', '전기 보일러 50L', '개', 50, ''],
  ['floor', '전기 보일러 80L', '개', 75, ''],
  ['floor', '전기 보일러 100L', '개', 95, ''],
  ['floor', '강화마루 8T', '평', 10.5, ''],
  ['floor', 'SPC 돌마루 7.0T', '평', 12, ''],
  ['floor', '모노륨 장판 3.2T', '평', 10.5, ''],
  ['window', '영림 창호', '평', 12, ''],
  ['window', 'KCC 창호', '평', 16, ''],
  ['window', 'LX 창호', '평', 20, ''],
  ['window', '영림 창호 (블루 반사유리)', '평', 15, ''],
  ['window', 'KCC 창호 (블루 반사유리)', '평', 19, ''],
  ['window', 'LX 창호 (블루 반사유리)', '평', 23, ''],
  ['window', '기타 제품', '정액', '', '별도 견적'],
  ['furniture', '상부장', 'm', 40, '기본 후드 포함'],
  ['furniture', '하부장', 'm', 65, '기본 싱크볼·수전·하이라이트 포함'],
  ['furniture', '현관 신발장 (반장)', '개', 65, '폭 1200~1500'],
  ['furniture', '현관 신발장 (키큰장)', '개', 95, '폭 1200~1500'],
  ['furniture', '붙박이장 (여닫이)', 'm', 68, ''],
  ['furniture', '붙박이장 (슬라이딩도어)', 'm', 83, ''],
  ['furniture', '아일랜드 식탁 (길이 1500 미만)', '개', 126, ''],
  ['furniture', '아일랜드 식탁 (길이 1800 미만)', '개', 160, ''],
  ['furniture', '냉장고장', '개', 38, '키큰장 상부장 및 EP판 포함 · 폭 1000'],
  ['furniture', '가스렌지 변경 (3구)', '개', 26, ''],
  ['furniture', '인덕션 변경 (3구)', '개', 45, ''],
  ['furniture', '인덕션 변경 (2구)', '개', 32, ''],
  ['furniture', '인덕션 변경 (1구)', '개', 18, ''],
  ['furniture', '인덕션+하이라이트 변경 (3구)', '개', 42, ''],
  ['furniture', '하이라이트 추가 (3구)', '개', 30, ''],
  ['furniture', '하이라이트 추가 (2구)', '개', 25, ''],
  ['furniture', '하이라이트 추가 (1구)', '개', 18, ''],
  ['furniture', '단독형 침니후드 변경', '개', 65, ''],
  ['furniture', '싱크 사각볼 + 폭포수전 변경', '개', 48, ''],
  ['furniture', '한샘 · 에넥스 · 기타 브랜드', '정액', '', '별도 견적'],
  ['wallpaper', '합지 벽지', '평', 10.5, ''],
  ['wallpaper', '실크 벽지', '평', 13, ''],
  ['artwall', '아트월 (방음보드 + 탬바루버 + 간접등 2개)', '개', 180, ''],
  ['artwall', '아트월 (ㄷ자 무드등 박스 + 실크벽지)', '개', 120, ''],
  ['bath', '욕실 천정 돔 시공', '개', 40, '기본은 편백 시공'],
  ['entry', '현관 전실 (3연동 중문 + 방음보드)', '개', 130, ''],
  ['door', '슬라이딩 목문 변경', '개', 35, '기본 여닫이 목문 → 슬라이딩'],
  ['gable', '박공천정 (편백루바 시공)', 'gable', '', '거실 및 주방'],
  ['floorpanel', '바닥 FF판넬 60T', '평', 15, ''],
  ['extdoor', '외부 단열방화문', '개', 85, ''],
  ['screen', '롤 방충망', '개', 20, ''],
  ['screen', '부엉이 방충망', '개', 70, ''],
  ['awning', '어닝 수동형 4000×2000', '개', 85, ''],
  ['awning', '어닝 수동형 5000×2000', '개', 98, ''],
  ['awning', '어닝 자동형 4000×2000', '개', 120, ''],
  ['awning', '어닝 자동형 5000×2000', '개', 135, ''],
  ['boiler', '준공 후 보일러실 (100T 판넬 + 사이딩 + 콘크리트 포함)', '평', 180, ''],
  ['toilet', '화장실 1개 추가', '개', 350, ''],
  ['toilet', '욕조', '개', 95, ''],
  ['toilet', '힘펠 환풍기', '개', 7, ''],
  ['toilet', '휴젠뜨 온풍기', '개', 55, ''],
  ['toilet', '샤워부스 (유리도어)', '개', 60, ''],
  ['toilet', '조적 젠다이 선반 시공', '개', 80, ''],
  ['toilet', '욕실 바닥 난방', '식', 35, ''],
  ['elec', '외부 CCTV 배선', '개', 17, ''],
  ['elec', '외부 콘센트 (박스 포함)', '개', 17, ''],
  ['elec', '실링팬 (기본 백색)', '개', 35, ''],
  ['elec', '실링팬 (원목)', '개', 40, ''],
  ['elec', '인터폰 (기본형)', '개', 60, ''],
  ['elec', '식탁등', '정액', '', '별도'],
  ['elec', '외부등 추가', '개', 20, '기본 4개 포함'],
  ['aircon', '시스템 냉·난방기', '정액', '', '별도 업체에 의뢰하여 시공함'],
];

function customOptionItems() {
  return CUSTOM_OPTION_TABLE.map(([opt, name, u, price, note]) => {
    const base = { no: '', opt, name, unitPrice: price, area: '', amount: '', note };
    if (u === 'heating') return { ...base, unit: '평당', priceRule: 'heating', priceLabel: '10~15평 600 / 16~22평 700 / 23~30평 800' };
    if (u === 'gable') return { ...base, unit: '평당', priceRule: 'gable', priceLabel: '10~15평 350 / 16~20평 480 / 21~25평 680 / 26~30평 880' };
    if (u === '식') return { ...base, unit: '수량', qtyUnit: '식', priceLabel: `1식 ${price}만원` };
    if (u === '정액') return { ...base, unit: '정액', priceLabel: '별도' };
    if (u === '평') return { ...base, unit: '평당', priceLabel: `평당 ${price}만원` };
    return { ...base, unit: '수량', qtyUnit: u, priceLabel: `${u}당 ${price}만원` };
  });
}

// 맞춤형 주문내용 = 기본 양식 항목(건축비만 맞춤형 단가, 습식난방은 옵션으로 이동) + 추가 선택 옵션
export function customItems() {
  const base = defaultItems()
    .filter((it) => it.priceRule !== 'heating')
    .map((it) => {
      if (it.priceRule === 'building') return { ...it, priceRule: 'customBuilding', note: '고객 맞춤형 주택 · 13~19평 290 / 20평 이상 280 (단가가 다른 경우 평당 단가를 직접 입력)' };
      return it;
    });
  return [...base, ...customOptionItems()];
}

// 맞춤형 '기본주택 포함 사항' — 계약서 제목 아래 고정 표시(새 계약은 작성 시점 문구를 baseSpec에 보관)
const CUSTOM_BASE_SPEC = [
  '1. 지붕·천정 : 징크판넬 260T 준불연 + 경량철골(아연각파이프 두께 2.0T · 50×50, 50×100, 100×100) + 다루끼 각재 + 합판 5T + 석고 (내선전기·등기구 포함) ※ 벽지 선택 시 추가금 발생',
  '2. 벽체 : 방습지 + OSB 합판 11.5T + 경량철골(아연각파이프 두께 2.0T · 50×50, 50×100, 100×100) + 비드법 가등급 단열재 50T 4겹 + 다루끼 각재 + 합판 5T + 석고 (전기 내선 포함) ※ 외장재·벽지 선택 시 추가금 발생',
  '3. 창호 : 내부·외부 백색 이중창(방충망 포함) + 픽스창 · 유리 24mm 페어 로이 아르곤가스 충진 브론즈 유리 <참존샤시>',
  '   기본 사이즈 — 거실창 2500×2100 / 침실창 1500×900 + 1500×900 픽스창 / 주방창 1500×700 / 욕실창 600×500 (창 개수는 도면 기준)',
  '   출입문 — 단열방화문 + 전자키 포함',
  '4. 욕실 : 벽·바닥, 현관 바닥, 주방 벽 타일 / 기구 세팅(세면대·양변기·샤워기·수건장·젠다이·기타 악세사리) / 천정 편백 시공 · 욕실 1개 포함',
];
// 창호 기본 사이즈 옛 문구(개수 표기 포함) → 새 문구 교정용
// 개수 표기만 뺐던 직전 문구(이중창 표기 포함)
// 표기 교정 후 사이즈 줄(고정) — 옛 계약 교정은 여기까지만(출입문 등 내용 추가는 새 계약에만)
const FIXED_WINDOW_SIZE_LINE = '   기본 사이즈 — 거실창 2500×2100 / 침실창 1500×900 + 1500×900 픽스창 / 주방창 1500×700 / 욕실창 600×500 (창 개수는 도면 기준)';
const PREV_WINDOW_SIZE_LINE = '   기본 사이즈 — 거실창 2500×2100 이중창 / 침실창 1500×900 이중창 + 1500×900 픽스창 / 주방창 1500×700 이중창 / 욕실창 600×500 이중창 (창 개수는 도면 기준)';
const OLD_WINDOW_SIZE_LINE = '   기본 사이즈 — 거실창 2500×2100 이중창 1조 / 침실창(1개 이내) 1500×900 이중창 1조 + 1500×900 픽스창 1조 / 주방창 1500×700 이중창 1조 / 욕실창 600×500 이중창 1조';
export function customBaseSpec() {
  return CUSTOM_BASE_SPEC.join('\n');
}

// 예전(기본주택 포함 사항을 서비스·기타 내용에 넣던 때)의 기본 문구 — 기존 계약에서 중복 제거용
const LEGACY_CUSTOM_EXTRA_NOTES = [
  '본 계약은 고객 취향대로 선택하는 맞춤형 모듈러 주택이며, 추가 옵션은 ㈜세움디자인하우징 모델하우스를 기준으로 시공한다.',
  '',
  '[ 기본주택 포함 사항 ]',
  CUSTOM_BASE_SPEC[0], CUSTOM_BASE_SPEC[1], // 1·2번은 당시와 동일
  '3. 창호 : 내부·외부 백색 이중창(방충망 포함) + 픽스창 · 유리 24mm 페어 로이 아르곤가스 충진 브론즈 유리', // 당시 원문
  OLD_WINDOW_SIZE_LINE,
  '4. 욕실 : 벽·바닥, 현관 바닥, 주방 벽 타일 / 기구 세팅(세면대·양변기·샤워기·수건장·젠다이·기타 악세사리) / 천정 판넬 시공 (돔 시공은 별도 40만원)', // 당시 원문
].join('\n');

// 고객 맞춤형 새 계약 생성
export function customContract() {
  const c = emptyContract();
  c.template = CUSTOM_TEMPLATE;
  c.modelId = CUSTOM_MODEL.id;
  c.modelName = CUSTOM_MODEL.name;
  c.items = customItems();
  c.baseSpec = customBaseSpec(); // 기본주택 포함 사항(작성 시점 문구 보관)
  c.extraNotes = ''; // 서비스·기타 내용은 특약 등 자유 기입
  recalc(c);
  return c;
}

// ──────────────────────────────────────────────────────────────
// 모델 프리셋 카탈로그 — 전시장별 모델·시작가 (온라인 카탈로그 기준, 총 39종)
//  id: 고유값, showroom: 소속 전시장, name: 모델명, category: 분류,
//  area: 기본 평수, startPrice: 시작가(모델 기본 총액, 만원 · 원가÷10,000)
// ※ 모델 추가/수정/가격변경은 이 배열만 바꾸면 새 계약 선택·편집기에 자동 반영됩니다.
export const MODELS = [
  // ── 본사 전시장 (27) ──
  { id: 'md01', showroom: '본사 전시장', name: 'STAY16-W', category: '준공용 주택', area: 16, startPrice: 6080 },
  { id: 'md02', showroom: '본사 전시장', name: 'CUBE-H3-BW', category: '특별 모델', area: 3, startPrice: 1080 },
  { id: 'md03', showroom: '본사 전시장', name: 'FOREST10-BK', category: '체류형 쉼터', area: 10, startPrice: 3300 },
  { id: 'md04', showroom: '본사 전시장', name: 'STAY16-B', category: '준공용 주택', area: 16, startPrice: 6080 },
  { id: 'md05', showroom: '본사 전시장', name: 'STAY18-WR', category: '전원주택', area: 18, startPrice: 6840 },
  { id: 'md06', showroom: '본사 전시장', name: 'STAY19-BK', category: '준공용 주택', area: 19, startPrice: 7220 },
  { id: 'md07', showroom: '본사 전시장', name: 'STAY20-R', category: '준공용 주택', area: 20, startPrice: 7600 },
  { id: 'md08', showroom: '본사 전시장', name: 'FOREST10-3-WB', category: '체류형 쉼터', area: 10, startPrice: 4700 },
  { id: 'md09', showroom: '본사 전시장', name: 'FOREST10-3-E', category: '체류형 쉼터', area: 10, startPrice: 4540 },
  { id: 'md10', showroom: '본사 전시장', name: 'CUBE-T4-K', category: '특별모델', area: 4, startPrice: 1280 },
  { id: 'md11', showroom: '본사 전시장', name: 'FOREST-G10-W', category: '특별모델', area: 10, startPrice: 5980 },
  { id: 'md12', showroom: '본사 전시장', name: 'CUBE-H5-BG', category: '특별 모델', area: 5, startPrice: 2900 },
  { id: 'md13', showroom: '본사 전시장', name: 'CUBE-H4-O', category: '특별 모델', area: 4, startPrice: 1350 },
  { id: 'md14', showroom: '본사 전시장', name: 'STAY10-4-W', category: '특별 모델', area: 10, startPrice: 1980 },
  { id: 'md15', showroom: '본사 전시장', name: 'STAY13-W', category: '세컨하우스', area: 13, startPrice: 6500 },
  { id: 'md16', showroom: '본사 전시장', name: 'STAY10-6-W', category: '준공용 주택', area: 10, startPrice: 5600 },
  { id: 'md17', showroom: '본사 전시장', name: 'FOREST10-M', category: '체류형 쉼터', area: 10, startPrice: 3200 },
  { id: 'md18', showroom: '본사 전시장', name: 'FOREST10-UB', category: '체류형 쉼터', area: 10, startPrice: 3300 },
  { id: 'md19', showroom: '본사 전시장', name: 'FOREST10-W', category: '체류형 쉼터', area: 10, startPrice: 3900 },
  { id: 'md20', showroom: '본사 전시장', name: 'FOREST10-WB', category: '체류형 쉼터', area: 10, startPrice: 3300 },
  { id: 'md21', showroom: '본사 전시장', name: 'FOREST10-BW', category: '체류형 쉼터', area: 10, startPrice: 3600 },
  { id: 'md22', showroom: '본사 전시장', name: 'FOREST10-Y', category: '체류형 쉼터', area: 10, startPrice: 1900 },
  { id: 'md23', showroom: '본사 전시장', name: 'FOREST8-N', category: '체류형 쉼터', area: 8, startPrice: 2950 },
  { id: 'md24', showroom: '본사 전시장', name: 'FOREST6-W', category: '체류형 쉼터', area: 6, startPrice: 1280 },
  { id: 'md25', showroom: '본사 전시장', name: 'FOREST6-G', category: '체류형 쉼터', area: 6, startPrice: 1680 },
  { id: 'md26', showroom: '본사 전시장', name: 'FOREST6-B', category: '체류형 쉼터', area: 6, startPrice: 1680 },
  { id: 'md27', showroom: '본사 전시장', name: 'FOREST6-M', category: '체류형 쉼터', area: 6, startPrice: 1280 },
  // ── 1전시장 (12) ──
  { id: 'md28', showroom: '1전시장', name: 'CUBE-H3-BW', category: '특별 모델', area: 3, startPrice: 1080 },
  { id: 'md29', showroom: '1전시장', name: 'FOREST10-E', category: '체류형 쉼터', area: 10, startPrice: 3800 },
  { id: 'md30', showroom: '1전시장', name: 'STAY15-BK', category: '전원주택', area: 15, startPrice: 5700 },
  { id: 'md31', showroom: '1전시장', name: 'STAY24-WB', category: '전원주택', area: 24, startPrice: 8400 },
  { id: 'md32', showroom: '1전시장', name: 'STAY15-B', category: '전원주택', area: 15, startPrice: 5700 },
  { id: 'md33', showroom: '1전시장', name: 'FOREST10-G', category: '체류형 쉼터', area: 10, startPrice: 3400 },
  { id: 'md34', showroom: '1전시장', name: 'FOREST8-Y', category: '체류형 쉼터', area: 8, startPrice: 2800 },
  { id: 'md35', showroom: '1전시장', name: 'FOREST10-4-W', category: '체류형 쉼터', area: 10, startPrice: 3800 },
  { id: 'md36', showroom: '1전시장', name: 'FOREST10-WG', category: '체류형 쉼터', area: 10, startPrice: 3400 },
  { id: 'md37', showroom: '1전시장', name: 'STAY12-6-W', category: '전원주택', area: 18, startPrice: 6360 },
  { id: 'md38', showroom: '1전시장', name: 'STAY20-4-BW', category: '준공용 주택', area: 20, startPrice: 8360 },
  { id: 'md39', showroom: '1전시장', name: 'STAY10-6-W', category: '전원주택', area: 16, startPrice: 6600 },
  // ── 강화전시장 (4) ──
  { id: 'md40', showroom: '강화전시장', name: 'STAY18-UB', category: '전원주택', area: 18, startPrice: 6840 },
  { id: 'md41', showroom: '강화전시장', name: 'STAY14.5-3-GB', category: '전원주택', area: 1, startPrice: 6500 },
  { id: 'md42', showroom: '강화전시장', name: 'FOREST9-O', category: '체류형 쉼터', area: 9, startPrice: 2970 },
  { id: 'md43', showroom: '강화전시장', name: 'FOREST10-W', category: '체류형 쉼터', area: 10, startPrice: 3300 },
  // ── 안동전시장 (9) ──
  { id: 'md44', showroom: '안동전시장', name: 'CUBE-H4-BK', category: '특별 모델', area: 4, startPrice: 1470 },
  { id: 'md45', showroom: '안동전시장', name: 'FOREST6-G', category: '체류형 쉼터', area: 6, startPrice: 1680 },
  { id: 'md46', showroom: '안동전시장', name: 'FOREST6-O', category: '체류형 쉼터', area: 6, startPrice: 980 },
  { id: 'md47', showroom: '안동전시장', name: 'FOREST10-WB', category: '체류형 쉼터', area: 10, startPrice: 3900 },
  { id: 'md48', showroom: '안동전시장', name: 'FOREST10-N', category: '체류형 쉼터', area: 10, startPrice: 3300 },
  { id: 'md49', showroom: '안동전시장', name: 'STAY20-WB', category: '전원주택', area: 20, startPrice: 7600 },
  { id: 'md50', showroom: '안동전시장', name: 'STAY16-C', category: '전원주택', area: 16, startPrice: 6080 },
  { id: 'md51', showroom: '안동전시장', name: 'STAY19-WB', category: '전원주택', area: 19, startPrice: 7220 },
  { id: 'md52', showroom: '안동전시장', name: 'STAY13-B', category: '전원주택', area: 13, startPrice: 4940 },
  // ── 광주전시장 (7) ──
  { id: 'md53', showroom: '광주전시장', name: 'STAY19-R', category: '전원주택', area: 19, startPrice: 7220 },
  { id: 'md54', showroom: '광주전시장', name: 'FOREST9-O', category: '체류형 쉼터', area: 9, startPrice: 2970 },
  { id: 'md55', showroom: '광주전시장', name: 'FOREST8-W', category: '체류형 쉼터', area: 8, startPrice: 3400 },
  { id: 'md56', showroom: '광주전시장', name: 'FOREST10-WG', category: '체류형 쉼터', area: 10, startPrice: 1880 },
  { id: 'md57', showroom: '광주전시장', name: 'STAY15-BK', category: '준공용 주택', area: 15, startPrice: 5700 },
  { id: 'md58', showroom: '광주전시장', name: 'STAY16-3GB', category: '준공용 주택', area: 16, startPrice: 6500 },
  { id: 'md59', showroom: '광주전시장', name: 'STAY25-R', category: '준공용 주택', area: 25, startPrice: 8750 },
];

export function getModel(id) {
  if (id === CUSTOM_MODEL.id) return CUSTOM_MODEL; // 고객 맞춤형 계약서(카탈로그 모델 없음)
  return MODELS.find((m) => m.id === id) || null;
}

// 모델 프리셋으로 새 계약 생성 (시작가·기본 평수 자동 세팅)
export function modelContract(id) {
  const c = emptyContract();
  const m = getModel(id);
  if (!m) return c;
  c.modelId = m.id;
  c.modelName = m.name;
  // 전시장은 '판매 영업사원의 소속'을 따른다 — 모델 소속(m.showroom)으로 덮어쓰지 않는다.
  // (모델은 카탈로그 분류일 뿐. 계약서 전시장은 로그인 사용자 소속으로 openEditor에서 설정)
  // 이 모델에서 숨길 옵션 항목 제거
  if (Array.isArray(m.hideItems) && m.hideItems.length) {
    c.items = c.items.filter((it) => !m.hideItems.some((h) => it.name.includes(h)));
  }
  // 건물건축비: 모델 시작가를 금액으로 고정(평수 변경/평당가 수정 시 자동계산으로 복귀)
  const b = c.items.find((it) => it.name.includes('건물건축비'));
  if (b) {
    b.area = m.area;
    if (m.area) b.unitPrice = Math.round(m.startPrice / m.area); // 참고용 평당가
    b.amount = m.startPrice;
    b.amountManual = true;
  }
  recalc(c);
  return c;
}
// ──────────────────────────────────────────────────────────────

const oneSig = (s) => ({ image: s?.image || '', signedAt: s?.signedAt || '', agent: s?.agent || '' });

// 이전에 저장된 계약(서명/무결성 필드 없음)도 안전하게 다루도록 기본 구조 보정
export function normalizeContract(contract) {
  // 고객 맞춤형: '싱크 사각볼 + (폭포)수전 변경' 괄호 제거(봉인 전 계약)
  if (isCustom(contract) && !(contract.integrity && contract.integrity.hash)) {
    for (const it of contract.items || []) if (it && it.name === '싱크 사각볼 + (폭포)수전 변경') it.name = '싱크 사각볼 + 폭포수전 변경';
  }
  // 고객 맞춤형: 디자인 루바강판 비고 '소·중·대·곡선' → '소·중·대골' 교정(봉인 전 계약)
  if (isCustom(contract) && !(contract.integrity && contract.integrity.hash)) {
    for (const it of contract.items || []) if (it && it.note === '소·중·대·곡선 선택 가능') it.note = '소·중·대골 선택 가능';
  }
  // 고객 맞춤형: 욕실 천정 '판넬 시공' → '편백 시공' 교정(봉인 전 계약)
  if (isCustom(contract) && !(contract.integrity && contract.integrity.hash)) {
    if (typeof contract.baseSpec === 'string') contract.baseSpec = contract.baseSpec.replace('천정 판넬 시공', '천정 편백 시공')
      .replace(OLD_WINDOW_SIZE_LINE, FIXED_WINDOW_SIZE_LINE) // 창 개수 표기 제거(도면 기준)
      .replace(PREV_WINDOW_SIZE_LINE, FIXED_WINDOW_SIZE_LINE); // 사이즈 줄 '이중창' 표기 제거
    for (const it of contract.items || []) if (it && it.opt === 'bath' && it.note === '기본은 판넬 시공') it.note = '기본은 편백 시공';
  }
  // 고객 맞춤형: 건물건축비 비고의 옛 표기(13~20평)를 13~19평으로 교정(봉인 전 계약, 기본 문구 그대로인 경우만)
  if (isCustom(contract) && !(contract.integrity && contract.integrity.hash) && Array.isArray(contract.items)) {
    const OLD_NOTE = '고객 맞춤형 주택 · 13~20평 290 / 20평 이상 280 (단가가 다른 경우 평당 단가를 직접 입력)';
    for (const it of contract.items) if (it && it.note === OLD_NOTE) it.note = OLD_NOTE.replace('13~20평', '13~19평');
  }
  // 고객 맞춤형: 예전에 서비스·기타 내용에 넣던 기본주택 포함 사항은 제목 아래 칸과 중복되므로 제거
  // (봉인되지 않은 계약만 — 봉인 건은 무결성 유지를 위해 손대지 않음)
  if (isCustom(contract) && !(contract.integrity && contract.integrity.hash) && typeof contract.extraNotes === 'string'
      && contract.extraNotes.trim().startsWith(LEGACY_CUSTOM_EXTRA_NOTES.trim())) {
    contract.extraNotes = contract.extraNotes.trim().slice(LEGACY_CUSTOM_EXTRA_NOTES.trim().length).replace(/^\s+/, '');
  }
  const s = contract.signatures || {};
  contract.signatures = { supplier: oneSig(s.supplier), approval: oneSig(s.approval), client: oneSig(s.client) };
  const i = contract.integrity || {};
  contract.integrity = { hash: i.hash || '', sealedAt: i.sealedAt || '', agent: i.agent || '' };
  if (typeof contract.modelId !== 'string') contract.modelId = contract.modelId || '';
  if (typeof contract.modelName !== 'string') contract.modelName = contract.modelName || '';
  if (typeof contract.extraNotes !== 'string') contract.extraNotes = contract.extraNotes || '';
  if (typeof contract.showroom !== 'string') contract.showroom = contract.showroom || '';
  if (typeof contract.salesperson !== 'string') contract.salesperson = contract.salesperson || '';
  if (typeof contract.memo !== 'string') contract.memo = contract.memo || '';
  normalizeStage(contract); // 진행상태 기본값 보정

  if (!Array.isArray(contract.extraCosts)) contract.extraCosts = []; // 기타 비용 목록 보정
  // 신분증 첨부 목록 보정 + 목록 표시용 매수 미러
  if (!Array.isArray(contract.idCards)) contract.idCards = [];
  contract.idCount = contract.idCards.length;
  // 협의도면 첨부 목록 보정 + 목록 표시용 매수 미러
  if (!Array.isArray(contract.drawings)) contract.drawings = [];
  contract.drawingCount = contract.drawings.length;
  if (!Array.isArray(contract.history)) contract.history = []; // 추가 사항·변경 이력 보정
  // 이동 설치비: 구버전 일반트럭 boolean(truck) → 수량(truckQty)으로 변환
  for (const it of contract.items || []) {
    if (it && it.unit === '거리') {
      if (it.truckQty == null) it.truckQty = it.truck ? 1 : 0;
      if (it.lowbedQty == null) it.lowbedQty = 0;
      delete it.truck;
    }
  }
  // 결제 스케줄: 중도금3(5단계) 기본값 보정, 수동 조정 플래그 기본값 보정
  const am = contract.amounts;
  if (am) {
    if (typeof am.interim3 !== 'number') am.interim3 = num(am.interim3); // 중도금3 (5단계) 기본값 보정
    if (typeof am.payManual !== 'boolean') am.payManual = false;
  }
  return contract;
}

// 키 순서에 무관하게 안정적인 JSON 문자열 (해시 입력용)
function stableStringify(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  const keys = Object.keys(v).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
}

// 계약 내용(integrity 필드 제외)의 SHA-256 지문 — 브라우저 Web Crypto 사용
export async function computeIntegrityHash(contract) {
  const { integrity, contractNo, stage, deletedAt, modelId, modelName, idCards, idCount, drawings, drawingCount, memo, deposit, permitRequired, permitType, history, editUnlock, lockedOnce, origSnapshot, ...rest } = contract; // 봉인값·채번·진행상태·휴지통·모델표시·신분증·협의도면·메모·계약금입금·인허가구분·추가이력·수정승인서명·완료잠금·원본스냅샷(관리용)은 내용 변경과 무관하므로 제외
  // '대표이사 승인'은 내부 결재용 메타데이터 → 봉인 해시에서 항상 제외 (승인해도 기존 봉인 안 깨짐, 기존 계약 호환)
  if (rest.signatures && 'approval' in rest.signatures) {
    const { approval, ...sigRest } = rest.signatures;
    rest.signatures = sigRest;
  }
  const bytes = new TextEncoder().encode(stableStringify(rest));
  const buf = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const num = (v) => {
  const n = parseFloat(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
};

// 결제 스케줄 자동 배분 비율 (제품합계 기준) — 결제 조건(payPlan)별
//  v1(기존 계약): 계약금 10% · 중도금1 30%(기초공사 완료 후) · 중도금2 40%(철골·외장·지붕 완료 후) · 중도금3 15%(내장목공 완료 시) · 잔금 5%(나머지)
//  v2(새 계약):   계약금 10% · 중도금1 30%(기초공사 시작 전) · 중도금2 40%(철골 공사 시작 전) · 중도금3 17%(지붕·외장공사 시작 전) · 잔금 3%(나머지)
//  v3(새 계약, 기본·맞춤형 공통): 계약금 10% · 중도금1 30%(기초공사 시작 전) · 중도금2 45%(철골·지붕·외장공사 시작 전) · 중도금3 12%(내장공사 시작 전) · 잔금 3%(나머지)
//  custom1: v3 도입 전 잠시 맞춤형에만 쓰던 조건(v3와 동일) — 그때 저장된 맞춤형 계약용
// ※ 새 계약은 작성 시 payPlan을 기록 → 비율을 바꿔도 이미 저장된 계약의 배분은 소급 변경되지 않음
export const PAY_PLAN_CURRENT = 'v3';
export const PAY_PLANS = {
  v1: { down: 0.10, interim1: 0.30, interim2: 0.40, interim3: 0.15, balance: 5,
        desc: { downPayment: '계약 시 입금', interim1: '기초공사 완료 후 입금', interim2: '철골·외장·지붕 완료 후 입금', interim3: '내장목공 완료 시 입금', balance: '준공서류 전달 / 이동설치시 출고 전 입금' } },
  // 고객 맞춤형(새 계약): 중도금2 45%(철골·지붕·외장공사 시작 전) · 중도금3 12%(내장공사 시작 전)
  custom1: { down: 0.10, interim1: 0.30, interim2: 0.45, interim3: 0.12, balance: 3,
        desc: { downPayment: '계약 시 입금', interim1: '기초공사 시작 전 입금', interim2: '철골·지붕·외장공사 시작 전 입금', interim3: '내장공사 시작 전 입금', balance: '준공서류 전달 전 / 이동설치시 출고 전 입금' } },
  v3: { down: 0.10, interim1: 0.30, interim2: 0.45, interim3: 0.12, balance: 3,
        desc: { downPayment: '계약 시 입금', interim1: '기초공사 시작 전 입금', interim2: '철골·지붕·외장공사 시작 전 입금', interim3: '내장공사 시작 전 입금', balance: '준공서류 전달 전 / 이동설치시 출고 전 입금' } },
  v2: { down: 0.10, interim1: 0.30, interim2: 0.40, interim3: 0.17, balance: 3,
        desc: { downPayment: '계약 시 입금', interim1: '기초공사 시작 전 입금', interim2: '철골 공사 시작 전 입금', interim3: '지붕·외장공사 시작 전 입금', balance: '준공서류 전달 전 / 이동설치시 출고 전 입금' } },
};
// payPlan이 없는 계약(이 기능 이전에 저장된 계약)은 v1
export const payPlanOf = (c) => PAY_PLANS[c && c.payPlan] || PAY_PLANS.v1;
export const PAY_UNIT_MAN = 100;        // 계약금·중도금 내림 단위: 백만원(=100만원)
// 계약금·중도금은 백만원 단위로 내림, 잔금은 나머지(= 총액 - 계약금 - 중도금 합계)

// 항목 금액(평당이면 평수×단가) 및 공급가/부가세/제품합계/결제스케줄 자동계산
// reprice: 신규 계약은 true(단가 규칙으로 금액 자동 계산).
//   기존에 저장된 계약은 false로 호출하여 저장된 금액을 그대로 보존한다.
//   (단가표가 바뀌어도 이미 체결·저장된 계약서 금액은 소급 변경되지 않음)
// touched: 사용자가 이번 편집에서 평수·수량·단가를 직접 고친 항목 인덱스(Set).
//   reprice=false여도 이 항목은 다시 계산한다(저장된 계약에서 수량을 새로 입력하는 경우).
export function recalc(contract, { reprice = true, touched = null } = {}) {
  // 썬룸 면적(썬룸 약식기초 계산용)
  const sun = contract.items.find((it) => it.key === 'sunroom');
  const sunArea = sun ? num(sun.area) : 0;
  const isTouched = (idx) => !!touched && touched.has(idx);
  const sunTouched = contract.items.some((it, idx) => it.key === 'sunroom' && isTouched(idx));

  let itemsSum = 0;
  contract.items.forEach((it, idx) => {
    const a = num(it.area);
    // 수량(평수)은 있는데 금액이 빈 항목은 합의된 금액이 없는 미완성 항목 → 기존 계약이어도 계산
    const unpriced = a > 0 && (it.amount === '' || it.amount == null);
    const live = reprice || isTouched(idx) || unpriced || (it.priceRule === 'sunroomFoundation' && sunTouched);
    if (!live || it.amountManual) {
      // 저장된 계약(reprice=false)에서 손대지 않은 항목 또는 금액 직접 수정 항목: 저장값 그대로 유지
    } else if (it.priceRule === 'building') {
      // 건물건축비: 24평 미만 평당 400 / 24평 이상 평당 370 (평당 단가 직접 입력 시 그 값 우선)
      if (!it.unitPriceManual) it.unitPrice = a >= 24 ? 370 : 400;
      it.amount = a > 0 && num(it.unitPrice) > 0 ? a * num(it.unitPrice) : '';
    } else if (it.priceRule === 'customBuilding') {
      // 고객 맞춤형 건물건축비: 20평 미만 평당 290 / 20평 이상 평당 280 (평당 단가 직접 입력 시 그 값 우선)
      if (!it.unitPriceManual) it.unitPrice = a >= 20 ? 280 : 290;
      it.amount = a > 0 && num(it.unitPrice) > 0 ? a * num(it.unitPrice) : '';
    } else if (it.priceRule === 'foundation') {
      // 기초공사: 13평 미만 평당 140, 13평 이상 평당 110
      it.amount = a > 0 ? a * (a < 13 ? 140 : 110) : '';
    } else if (it.priceRule === 'heating') {
      // 습식난방: 10~15평 600, 16~22평 700, 23평 이상 800 (구간별 정액)
      it.amount = a > 0 ? (a <= 15 ? 600 : a <= 22 ? 700 : 800) : '';
    } else if (it.priceRule === 'gable') {
      // 박공천정(편백루바): 10~15평 350, 16~20평 480, 21~25평 680, 26평 이상 880 (구간별 정액)
      it.amount = a > 0 ? (a <= 15 ? 350 : a <= 20 ? 480 : a <= 25 ? 680 : 880) : '';
    } else if (it.priceRule === 'sunroomFoundation') {
      // 썬룸 약식기초(300T): 썬룸 면적 × 65
      it.amount = sunArea > 0 ? sunArea * 65 : '';
    } else if ((it.unit === '평당' || it.unit === '수량') && num(it.unitPrice) > 0) {
      // 평수(또는 수량 m·개) 입력 시 수량×단가, 지우면 금액도 비움
      it.amount = a > 0 ? Math.round(a * num(it.unitPrice) * 100) / 100 : '';
    } else if (it.unit === '거리') {
      const fee = computeMoveFee(it);
      if (fee !== '') it.amount = fee;
    }
    itemsSum += num(it.amount);
  });
  // 기타 비용(어닝 등 추가 옵션) 금액도 공급가 합계에 포함
  for (const ec of contract.extraCosts || []) itemsSum += num(ec.amount);
  const a = contract.amounts;
  a.itemsSupply = Math.round(itemsSum);
  // 제품공급가: 직접 입력값이 있으면 우선, 없으면 항목 합계
  const hasManual = a.supplyManual !== '' && a.supplyManual != null;
  a.productSupply = hasManual ? Math.round(num(a.supplyManual)) : a.itemsSupply;
  a.vat = Math.round(a.productSupply * 0.1);
  a.productTotal = a.productSupply + a.vat;

  // 결제 스케줄 자동 배분 (총액 기준) — 수동 조정 모드면 건너뜀
  // 계약금·중도금은 백만원 단위로 내림, 끝자리는 잔금이 흡수
  if (!a.payManual) {
    const total = a.productTotal;
    const floorUnit = (v) => Math.floor(v / PAY_UNIT_MAN) * PAY_UNIT_MAN;
    const R = payPlanOf(contract);
    a.downPayment = floorUnit(total * R.down);
    a.interim1 = floorUnit(total * R.interim1);
    a.interim2 = floorUnit(total * R.interim2);
    a.interim3 = floorUnit(total * R.interim3);
    a.balance = total - a.downPayment - a.interim1 - a.interim2 - a.interim3;
  }
  return contract;
}

// 결제 스케줄 합계와 미배정 잔액(만원)
export function paymentRemaining(contract) {
  const a = contract.amounts;
  const scheduled = num(a.downPayment) + num(a.interim1) + num(a.interim2) + num(a.interim3) + num(a.balance);
  return a.productTotal - scheduled;
}

// 만원 → '12,345' 형태
export function fmtMan(v) {
  const n = num(v);
  if (!n) return '';
  return n.toLocaleString('ko-KR');
}

// 만원 → 원 환산 표시 ('1억 2,345만원' 형태는 한글 변환 함수 사용)
export function manToWon(v) {
  return num(v) * 10000;
}

// 만원 금액을 한글 표기로 (예: 11400 -> '일억 일천사백만원')
export function manToKorean(manValue) {
  const man = Math.round(num(manValue));
  if (!man) return '';
  const won = man * 10000;
  return numberToKorean(won) + '원';
}

const DIGITS = ['', '일', '이', '삼', '사', '오', '육', '칠', '팔', '구'];
const SMALL_UNIT = ['', '십', '백', '천'];
const BIG_UNIT = ['', '만', '억', '조'];

function numberToKorean(n) {
  if (n === 0) return '영';
  let result = '';
  let groupIdx = 0;
  while (n > 0) {
    const group = n % 10000;
    if (group > 0) {
      result = group4ToKorean(group) + BIG_UNIT[groupIdx] + ' ' + result;
    }
    n = Math.floor(n / 10000);
    groupIdx++;
  }
  return result.trim();
}

function group4ToKorean(n) {
  let s = '';
  let pos = 0;
  while (n > 0) {
    const d = n % 10;
    if (d > 0) {
      // '일십','일백','일천'은 통상 '십','백','천'으로 표기
      const digit = d === 1 && pos > 0 ? '' : DIGITS[d];
      s = digit + SMALL_UNIT[pos] + s;
    }
    n = Math.floor(n / 10);
    pos++;
  }
  return s;
}
