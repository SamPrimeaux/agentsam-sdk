// Public-domain Classic World English Bible, https://ebible.org/eng-web/
const readings = [
  ['Ephesians 4:29','Let no corrupt speech proceed out of your mouth, but only what is good for building others up as the need may be, that it may give grace to those who hear.','EPH04'],
  ['Psalm 46:1','God is our refuge and strength, a very present help in trouble.','PSA046'],
  ['1 Corinthians 16:14','Let all that you do be done in love.','1CO16'],
  ['Psalm 23:2','He makes me lie down in green pastures. He leads me beside still waters.','PSA023'],
  ['Ephesians 4:32','And be kind to one another, tender hearted, forgiving each other, just as God also in Christ forgave you.','EPH04'],
  ['Psalm 46:10','“Be still, and know that I am God. I will be exalted among the nations. I will be exalted on the earth.”','PSA046'],
  ['Psalm 23:3','He restores my soul. He guides me in the paths of righteousness for his name’s sake.','PSA023'],
];
const epoch = Date.UTC(2026,11,15);
export function dailyScripture(timeZone='UTC', now=new Date()) {
  if (typeof timeZone !== 'string' || timeZone.length > 100) throw Object.assign(new Error('invalid_timezone'),{status:400});
  let parts;
  try {parts=new Intl.DateTimeFormat('en-US',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);}
  catch {throw Object.assign(new Error('invalid_timezone'),{status:400});}
  const part = key=>parts.find(p=>p.type===key)?.value;
  const date=part('year')+'-'+part('month')+'-'+part('day');
  const offset=Math.floor((Date.parse(date+'T00:00:00Z')-epoch)/86400000);
  const [reference,text,chapter]=readings[((offset%readings.length)+readings.length)%readings.length];
  return {schemaVersion:1, kind:'scripture', date, timeZone, reference,text,translation:'WEB',sourceUrl:'https://ebible.org/eng-web/'+chapter+'.htm',
    artwork:{type:'scene',sceneKey:'celestial-forest',seed:92841,animated:true}, collection:'scripture'};
}
