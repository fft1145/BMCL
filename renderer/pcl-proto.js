/* ============================================================
   PCL.Proto 组件行为移植
   目前包含 PCard 的可折叠卡片：点击卡片标题栏折叠 / 展开。
   只在 PCL 主题下生效，BMCL 主题保持原样。
   ============================================================ */
(function () {
  'use strict';

  function isProtoTheme() {
    return !document.body.classList.contains('theme-bmcl');
  }

  function setupCard(card) {
    if (card.classList.contains('pcl-fold')) return;
    var head = card.querySelector(':scope > .card-head');
    if (!head) return;
    var rest = Array.prototype.filter.call(card.children, function (el) {
      return el !== head;
    });
    if (!rest.length) return;

    card.classList.add('pcl-fold');
    head.setAttribute('role', 'button');
    head.setAttribute('tabindex', '0');
    head.setAttribute('aria-expanded', 'true');
    if (!head.title) head.title = '点击折叠 / 展开';

    function toggle(event) {
      if (!isProtoTheme()) return;
      if (event && event.target && event.target.closest &&
          event.target.closest('button,a,input,select,textarea,.no-fold')) return;
      var folded = card.classList.toggle('folded');
      head.setAttribute('aria-expanded', folded ? 'false' : 'true');
    }

    head.addEventListener('click', toggle);
    head.addEventListener('keydown', function (event) {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      toggle(event);
    });
  }

  function init() {
    if (!isProtoTheme()) return;
    var cards = document.querySelectorAll('#page-settings .set-sub > .card');
    Array.prototype.forEach.call(cards, setupCard);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
