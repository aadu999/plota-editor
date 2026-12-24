const s = require('sharp');
const G = process.argv[2], OUT = process.argv[3];
(async () => {
  const jobs = [];
  for (const f of ['bold', 'editorial', 'minimal', 'clean'])
    jobs.push([`${G}/chart/${f}.png`, `${OUT}/chart-${f}.webp`, 960, null]);
  jobs.push([`${G}/aws/cloud-aws.png`, `${OUT}/repo-aws.webp`, 1800, null]);
  const crop = { left: 96, top: 96, width: 2057, height: 1157 };
  jobs.push([`${G}/deck/studio-3.png`, `${OUT}/deck-studio-chart.webp`, 1280, crop]);
  jobs.push([`${G}/deck/midnight-1.png`, `${OUT}/deck-midnight-cover.webp`, 720, crop]);
  jobs.push([`${G}/deck/paper-2.png`, `${OUT}/deck-paper-kpis.webp`, 720, crop]);
  jobs.push([`${G}/deck/midnight-4.png`, `${OUT}/deck-midnight-process.webp`, 720, crop]);
  for (const [i, o, w, c] of jobs) {
    let p = s(i); if (c) p = p.extract(c);
    const info = await p.resize(w).webp({ quality: 80, effort: 6, smartSubsample: true }).toFile(o);
    console.log(o.split('/').pop(), info.width + 'x' + info.height, (info.size / 1024).toFixed(1) + ' KB');
  }
})();
