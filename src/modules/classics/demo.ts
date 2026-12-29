import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../../db';
import { posts, series, seriesPosts, tournaments } from '../../db/schema';
import { createRankie } from '../posts/posts.service';
import { createRankieSchema } from '../posts/posts.schemas';
import { createPath } from '../paths/paths.service';
import { createPathSchema } from '../paths/paths.schemas';
import { createTournament, getTournament, openRound, setMatchSchedule } from '../tournaments/tournaments.service';
import { createTournamentSchema } from '../tournaments/tournaments.schemas';

/**
 * BÀI GIỚI THIỆU của @rankev: mỗi bài cho thấy một tính năng (chủ dự án yêu cầu 28/12/2026).
 * Ảnh do công cụ tạo ảnh vẽ, video tự dựng: không vướng bản quyền. Không có phiếu nào được cài sẵn.
 * Tệp nằm ở repo web: public/classics/mau.
 */
const U = (f: string) => `https://rankev-web.vercel.app/classics/mau/${f}`;
const pics = (list: [label: string, file: string][]) => list.map(([label, f]) => ({ label, imageUrl: U(f.includes('.') ? f : `${f}.webp`) }));

export const DEMO_TOURNAMENT = 'Meme mèo hay nhất';
export const DEMO_SERIES = 'Tết của bạn';
const ROUND_HOURS = 48;

const PATH = {
  type: 'path', title: 'Con mèo biến mất trong đêm mất điện',
  caption: 'Điện tắt, và Cam, con mèo của bạn, không còn ở chỗ cũ. Chạm vào nơi bạn muốn tìm trong tranh. Có 4 kết thúc.',
  tags: ['truyentuongtac', 'meo'], media: { url: U('canh-phong.webp'), type: 'image' },
  revealMode: 'names', hideEndingCount: false, allowGuestPresent: true,
  questions: [
    { key: 'phong', isEntry: true, sceneImageUrl: U('canh-phong.webp'), text: 'Căn phòng tối om. Rèm cửa lay động, cánh tủ hé mở, và có tiếng bước chân khe khẽ trên cầu thang.', answers: [
      { label: 'Nhìn ra ngoài cửa sổ', hotspotX: 11, hotspotY: 42, targetType: 'question', targetKey: 'vuon' },
      { label: 'Mở cánh tủ', hotspotX: 55, hotspotY: 42, targetType: 'ending', targetKey: 'Ngủ quên trong tủ' },
      { label: 'Đi theo tiếng bước chân', hotspotX: 90, hotspotY: 48, targetType: 'question', targetKey: 'gac' },
    ] },
    { key: 'gac', sceneImageUrl: U('canh-gac.webp'), text: 'Gác mái đầy bụi. Chiếc rương cũ mở nắp. Ở góc kia, một cái thùng giấy vừa động đậy.', answers: [
      { label: 'Soi đèn vào rương', hotspotX: 20, hotspotY: 48, targetType: 'question', targetKey: 'vuon' },
      { label: 'Rón rén lại gần thùng giấy', hotspotX: 80, hotspotY: 58, targetType: 'ending', targetKey: 'Thám tử trong thùng giấy' },
    ] },
    { key: 'vuon', sceneImageUrl: U('canh-vuon.webp'), text: 'Có tiếng meo vọng từ ngoài vườn. Trăng sáng rõ cả lối đi. Nhà kho hắt ra ánh đèn, còn trên cây có gì đó đang nhìn bạn.', answers: [
      { label: 'Ngước lên cây', hotspotX: 20, hotspotY: 32, targetType: 'ending', targetKey: 'Kẻ ngắm trăng' },
      { label: 'Đẩy cửa nhà kho', hotspotX: 82, hotspotY: 48, targetType: 'ending', targetKey: 'Bí mật của Cam' },
    ] },
  ],
  endings: [
    { name: 'Ngủ quên trong tủ', imageUrl: U('ket-tu.webp'), comment: 'Cam ngủ say trên chồng áo len của bạn từ chiều. Bạn là người luôn tìm ở nơi gần nhất trước, và thường là đúng.' },
    { name: 'Kẻ ngắm trăng', imageUrl: U('ket-cay.webp'), comment: 'Mất điện nên trăng đẹp hơn mọi khi. Cam chỉ muốn có người ra ngắm cùng.' },
    { name: 'Bí mật của Cam', imageUrl: U('ket-kho.webp'), comment: 'Cam không đi lạc. Nó đang trông ba đứa con mới sinh, và chờ bạn đến gặp chúng.' },
    { name: 'Thám tử trong thùng giấy', imageUrl: U('ket-hop.webp'), comment: 'Cam cũng đang điều tra vụ mất điện. Từ giờ hai bạn là cộng sự.' },
  ],
};

const RANKIES = [
  { title: 'Hình động chờ tải nào đỡ sốt ruột nhất?', caption: 'Xếp hạng bằng video. Giữ vào một ô để xem to.', tags: ['video', 'thietke'], votingType: 'single', chartType: 'bar',
    options: pics([['Ba chấm nhảy', 'vong-cham.mp4'], ['Vòng xoay', 'vong-xoay.mp4'], ['Sóng cột', 'vong-song.mp4'], ['Hành tinh', 'vong-quy-dao.mp4']]) },
  { title: 'Bữa sáng nào ngon nhất?', caption: 'Chọn một món. Chọn xong, thử xem kết quả ở dạng "Mảng ảnh" và "100 người".', tags: ['amthuc'], votingType: 'single', chartType: 'bar',
    options: pics([['Phở', 'pho'], ['Bánh mì', 'banh-mi'], ['Xôi', 'xoi'], ['Bún chả', 'bun-cha'], ['Cơm tấm', 'com-tam'], ['Hủ tiếu', 'hu-tieu'], ['Bánh cuốn', 'banh-cuon'], ['Bún bò', 'bun-bo']]) },
  { title: 'Top 5 món ăn vặt của bạn', caption: 'Tự xếp từ hạng 1 đến hạng 5, rồi so với bảng của mọi người.', tags: ['amthuc', 'top5'], votingType: 'ranking', chartType: 'bar',
    options: pics([['Bắp nướng', 'bap-nuong'], ['Khoai nướng', 'khoai-nuong'], ['Chè', 'che'], ['Trà sữa', 'tra-sua'], ['Bánh tráng trộn', 'banh-trang'], ['Kem dừa', 'kem-dua'], ['Bánh bao', 'banh-bao'], ['Xoài chấm muối ớt', 'xoai']]) },
  { title: 'Quả bóng nào nảy giống thật hơn?', caption: 'Hai video chạy khớp nhau từng khung hình. Bấm 1x để xem chậm lại và nhìn lúc bóng chạm đất.', tags: ['video', 'hoathinh'], votingType: 'single', chartType: 'head_to_head',
    options: pics([['Bóng cứng', 'bong-cung.mp4'], ['Bóng biết nhún', 'bong-mem.mp4']]) },
  { title: 'Trà sữa hay Chè?', caption: 'Chạm bao nhiêu lần cũng được. Phe nào chạm nhiều hơn thì thắng.', tags: ['amthuc'], votingType: 'unlimited', chartType: 'tug',
    options: pics([['Trà sữa', 'tra-sua'], ['Chè', 'che']]) },
  { title: 'Mai vàng hay Hoa đào?', caption: 'Sắc hoa nào mới là Tết?', tags: ['tet'], votingType: 'single', chartType: 'scale',
    options: pics([['Mai vàng', 'mai'], ['Hoa đào', 'dao']]) },
];
const TET = [
  { title: 'Món nào không thể thiếu trong mâm cơm Tết?', tags: ['tet', 'amthuc'], votingType: 'single', chartType: 'bar', options: pics([['Bánh chưng', 'banh-chung'], ['Thịt kho trứng', 'thit-kho'], ['Nem rán', 'nem-ran'], ['Dưa hành', 'dua-hanh']]) },
  { title: 'Xếp hạng hoa và cây ngày Tết', tags: ['tet'], votingType: 'ranking', chartType: 'bar', options: pics([['Mai vàng', 'mai'], ['Đào', 'dao'], ['Quất', 'quat'], ['Cúc', 'cuc']]) },
  { title: 'Bạn mong điều gì nhất khi Tết đến?', caption: 'Được chọn nhiều đáp án.', tags: ['tet'], votingType: 'multiple', chartType: 'bar', options: pics([['Pháo hoa giao thừa', 'phao-hoa'], ['Lì xì', 'li-xi'], ['Thức canh nồi bánh', 'noi-banh'], ['Nhà cửa sạch tinh tươm', 'don-nha']]) },
];
const CATS = pics([['Hạn nộp 5 giờ', 'meo-deadline'], ['Hết cơm', 'meo-het-com'], ['Kế hoạch cuối tuần', 'meo-cuoi-tuan'], ['Đi ngang tủ lạnh', 'meo-rinh'], ['Căn nhà 500 nghìn', 'meo-hop'], ['Trời 25 độ', 'meo-chan'], ['Đọc báo sáng', 'meo-bao'], ['Cái cốc tự rơi', 'meo-coc']])
  .map((c) => ({ name: c.label, imageUrl: c.imageUrl }));

const contestants = (rows: [string, string][]) => pics(rows).map((c) => ({ name: c.label, imageUrl: c.imageUrl }));
export const DEMO_TOURNAMENTS = [
  { title: DEMO_TOURNAMENT, caption: '8 meme, đấu loại từng cặp. Mỗi vòng mở 2 ngày, nhiều phiếu hơn thì đi tiếp.', tags: ['meme', 'meo'], contestants: CATS },
  { title: 'Món Việt vô địch', duelStyle: 'hp', caption: '8 món, chỉ một món đứng trên bục. Mỗi vòng mở 2 ngày.', tags: ['amthuc'],
    contestants: contestants([['Phở', 'pho'], ['Bún chả', 'bun-cha'], ['Cơm tấm', 'com-tam'], ['Bánh mì', 'banh-mi'], ['Bún bò', 'bun-bo'], ['Hủ tiếu', 'hu-tieu'], ['Bánh cuốn', 'banh-cuon'], ['Xôi', 'xoi']]) },
  { title: 'Đấu trường video: hình động chờ tải', caption: 'Đấu thủ là video. Mỗi trận chiếu hai video cùng lúc.', tags: ['video'],
    contestants: contestants([['Ba chấm nhảy', 'vong-cham.mp4'], ['Vòng xoay', 'vong-xoay.mp4'], ['Sóng cột', 'vong-song.mp4'], ['Hành tinh', 'vong-quy-dao.mp4']]) },
];

export async function ensureDemo(authorId: string, have: Set<string>): Promise<number> {
  let created = 0;
  const make = async (r: Record<string, unknown>) => {
    if (have.has(r.title as string)) return;
    await createRankie(authorId, createRankieSchema.parse({ type: 'rankie', live: true, allowGuestPresent: true, ...r }));
    created++;
  };
  for (const r of TET) await make(r);
  const [s] = await db.select({ id: series.id }).from(series).where(and(eq(series.authorId, authorId), eq(series.name, DEMO_SERIES)));
  if (!s) {
    const [ser] = await db.insert(series).values({ name: DEMO_SERIES, authorId }).returning({ id: series.id });
    for (let i = 0; i < TET.length; i++) {
      const [p] = await db.select({ id: posts.id }).from(posts).where(and(eq(posts.authorId, authorId), eq(posts.title, TET[i].title), isNull(posts.deletedAt)));
      if (p) await db.insert(seriesPosts).values({ seriesId: ser.id, postId: p.id, position: i }).onConflictDoNothing();
    }
  }
  for (const r of RANKIES) await make(r);
  if (!have.has(PATH.title)) { await createPath(authorId, createPathSchema.parse(PATH)); created++; }

  for (const d of DEMO_TOURNAMENTS) {
    const [t] = await db.select({ id: tournaments.id }).from(tournaments).where(and(eq(tournaments.authorId, authorId), eq(tournaments.title, d.title)));
    if (t) continue;
    await createTournament(authorId, createTournamentSchema.parse({ allowGuestPresent: true, ...d }));
    created++;
  }
  for (const d of DEMO_TOURNAMENTS) await advanceDemoTournament(authorId, d.title);
  return created;
}

/** Giải mẫu không có người trông: mở vòng kế tiếp khi vòng trước xong; trận hoà thì mở thêm giờ. Người thắng luôn do phiếu thật. */
export async function advanceDemoTournament(authorId: string, title = DEMO_TOURNAMENT): Promise<void> {
  const [row] = await db.select({ id: tournaments.id }).from(tournaments).where(and(eq(tournaments.authorId, authorId), eq(tournaments.title, title)));
  if (!row) return;
  const t = await getTournament(row.id);
  if (!t || t.championRef) return;
  const now = Date.now();
  const ms = t.matches.filter((m) => m.round === t.currentRound && m.aRef && m.bRef && !m.winnerRef);
  for (const m of ms) {
    if (m.closesAt && new Date(m.closesAt).getTime() <= now) await setMatchSchedule(row.id, authorId, m.round, m.position, { closesAt: new Date(now + ROUND_HOURS * 3600e3) });
  }
  if (ms.some((m) => !m.opensAt)) await openRound(row.id, authorId, t.currentRound, ROUND_HOURS);
}
