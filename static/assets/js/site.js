(function ($) {
  function slick(selector, show, breakpoints, extra) {
    var $el = $(selector);
    if (!$el.length) return;
    $el.slick($.extend({
      slidesToShow: show,
      slidesToScroll: 1,
      dots: false,
      focusOnSelect: true,
      autoplay: !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      autoplaySpeed: 3500,
      arrows: false,
      responsive: breakpoints.map(function (b) {
        return { breakpoint: b[0], settings: { slidesToShow: b[1] } };
      })
    }, extra || {}));
  }

  slick('.slider-for', 4, [[991, 3], [767, 2], [580, 2]]);
  var $words = $('<div class="np-slide-words"></div>').appendTo('.testimonial-heading-width');
  slick('.slider-testimonial', 4, [[1366, 3], [1200, 2], [767, 1]], {
    arrows: true,
    autoplay: false,
    appendArrows: $words,
    prevArrow: '<button type="button" class="np-slide-word">Previous</button>',
    nextArrow: '<button type="button" class="np-slide-word">Next</button>'
  });
  slick('.slider-gallery', 4, [[991, 2], [767, 2], [480, 1]]);
  slick('.slider-instgram', 4, [[1200, 3], [991, 3], [767, 2], [480, 1]]);
  slick('.slider-skill-based', 2, [[1200, 2], [991, 2], [767, 1]]);

  $('.navbar-toggler').on('click', function () {
    $(this).toggleClass('active');
  });

  $('.custom-date').on('click', function () {
    $(this).addClass('floating_label_custom');
  });

  var desktop = window.matchMedia('(min-width: 992px)');
  $('.navbar .dropdown-toggle').each(function () {
    this.addEventListener('click', function (e) {
      if (desktop.matches && e.detail > 0 && window.matchMedia('(hover: hover)').matches) e.stopPropagation();
    });
  });
  $('.navbar .dropdown').on('mouseleave', function () {
    if (!desktop.matches) return;
    var t = $(this).children('.dropdown-toggle')[0];
    if (t.classList.contains('show')) bootstrap.Dropdown.getOrCreateInstance(t).hide();
  });
})(jQuery);
