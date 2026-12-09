import config from './src/config.js';
import { launchBrowser, openWhatsApp, openGroup, closeBrowser } from './src/browser.js';

async function testScrape() {
  const { browser, page } = await launchBrowser(config);
  try {
    await openWhatsApp(page);
    await openGroup(page, config.GROUP_NAME, { COLD_START_WAIT_MS: 5000 });

    const domInfo = await page.evaluate(() => {
      const byDataId = document.querySelectorAll('#main div[data-id]');
      const byRoleRow = document.querySelectorAll('#main div[role="row"]');
      const byMsgClass = document.querySelectorAll('#main div.message-in, #main div.message-out');
      const allPrePlain = document.querySelectorAll('#main [data-pre-plain-text]');

      return {
        countByDataId: byDataId.length,
        countByRoleRow: byRoleRow.length,
        countByMsgClass: byMsgClass.length,
        countPrePlain: allPrePlain.length,
        samples: Array.from(allPrePlain).slice(0, 3).map(el => el.getAttribute('data-pre-plain-text'))
      };
    });

    console.log('DOM info in opened group:', JSON.stringify(domInfo, null, 2));
  } finally {
    await closeBrowser(browser);
  }
}

testScrape().catch(console.error);
