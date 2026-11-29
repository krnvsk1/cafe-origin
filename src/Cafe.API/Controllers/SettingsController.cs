using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Cafe.API.Authorization;
using Cafe.API.Extensions;
using Cafe.API.Options;
using Cafe.API.Services;
using Cafe.API.Data;
using Cafe.API.Models;
using Cafe.API.Services.Printing;

namespace Cafe.API.Controllers
{
    /// <summary>
    /// Публичные настройки заведения, нужные клиенту (часы работы и т.п.)
    /// </summary>
    [ApiController]
    [Route("api/settings")]
    public class SettingsController : ControllerBase
    {
        private readonly RestaurantOptions _restaurant;
        private readonly IPaymentService _payments;
        private readonly BrandSettingsProvider _brand;
        private readonly ApplicationDbContext _context;
        private readonly IOrderStatusService _orderStatus;
        private readonly OrderPrecheckService _prechecks;
        private readonly ILogger<SettingsController> _logger;

        public SettingsController(IOptions<RestaurantOptions> restaurant, IPaymentService payments, BrandSettingsProvider brand,
            ApplicationDbContext context, IOrderStatusService orderStatus, OrderPrecheckService prechecks, ILogger<SettingsController> logger)
        {
            _restaurant = restaurant.Value;
            _payments = payments;
            _brand = brand;
            _context = context;
            _orderStatus = orderStatus;
            _prechecks = prechecks;
            _logger = logger;
        }

        public class BrandRequest
        {
            public string Name { get; set; } = string.Empty;
            public string? Tagline { get; set; }
        }

        [HttpGet]
        public async Task<IActionResult> Get()
        {
            var nowUtc = DateTime.UtcNow;
            var brand = await _brand.GetAsync();
            return Ok(new
            {
                BrandName = brand.DisplayName,
                BrandTagline = brand.Tagline,
                _restaurant.TimeZone,
                _restaurant.OpenTime,
                _restaurant.CloseTime,
                _restaurant.MinLeadMinutes,
                _restaurant.MaxDaysAhead,
                _restaurant.Latitude,
                _restaurant.Longitude,
                IsOpenNow = _restaurant.IsWithinWorkingHours(nowUtc),
                OnlinePaymentEnabled = _payments.OnlineEnabled,
                ServiceModes = await ServiceModesProvider.GetAsync(_context),
                ServerTimeUtc = nowUtc
            });
        }

        [HttpPut("service-modes")]
        [HasPermission(Permissions.Settings)]
        public async Task<IActionResult> SaveServiceModes([FromBody] ServiceModes modes)
        {
            if (modes == null) return BadRequest(new { message = "Укажите режимы заведения" });
            if (!modes.PosEnabled && !modes.WaiterEnabled)
                return BadRequest(new { message = "Оставьте включённой кассу или работу официантов" });
            await using var tx = await _context.Database.BeginTransactionAsync();
            var previous = await ServiceModesProvider.GetAsync(_context);
            if (previous.PosEnabled && !modes.PosEnabled
                && await _context.Orders.AnyAsync(o => o.Source == PosController.Source && o.PaymentStatus == "unpaid" && o.Status != OrderStatuses.Cancelled))
                return BadRequest(new { message = "Сначала оплатите или отмените неоплаченные предчеки кассы" });
            if (previous.WaiterEnabled && !modes.WaiterEnabled
                && await _context.TableChecks.AnyAsync(c => c.Status == CheckStatuses.Open))
                return BadRequest(new { message = "Сначала закройте открытые счета официантов" });
            if (previous.KitchenEnabled && !modes.KitchenEnabled)
            {
                var waiting = await _context.Orders.Where(o => o.Status == OrderStatuses.New
                    || o.Status == OrderStatuses.Accepted || o.Status == OrderStatuses.Preparing
                    || (o.Source == SiteOrdersController.Source && o.Status == OrderStatuses.Ready))
                    .Where(o => o.Source == WaiterController.Source
                        || (o.Source == PosController.Source && o.PaymentStatus == "paid")
                        || (o.Source == SiteOrdersController.Source && o.PaymentStatus == "paid"))
                    .OrderBy(o => o.CreatedAt).ToListAsync();
                foreach (var order in waiting)
                {
                    var target = order.Source == SiteOrdersController.Source
                        ? OrderStatuses.Ready
                        : order.PaymentStatus == "paid" ? OrderStatuses.Completed : OrderStatuses.Ready;
                    await _orderStatus.ChangeStatusAsync(order, target);
                    if (order.Source == SiteOrdersController.Source)
                    {
                        try { await _prechecks.EnqueueOnceAsync(order.Id, User.GetUserId()); }
                        catch (Exception ex) { _logger.LogError(ex, "Не удалось автоматически напечатать предчек заказа с сайта #{OrderId}", order.Id); }
                    }
                }
            }
            await ServiceModesProvider.SaveAsync(_context, modes, User.GetUserId());
            await tx.CommitAsync();
            return await Get();
        }

        // PUT: api/settings/brand — название заведения и подзаголовок
        [HttpPut("brand")]
        [HasPermission(Permissions.Settings)]
        public async Task<IActionResult> SaveBrand([FromBody] BrandRequest r)
        {
            var name = (r.Name ?? "").Trim();
            if (name.Length == 0) return BadRequest(new { message = "Введите название заведения" });
            if (name.Length > 60) return BadRequest(new { message = "Название — не длиннее 60 символов" });
            var tagline = string.IsNullOrWhiteSpace(r.Tagline) ? null : r.Tagline.Trim();
            if (tagline?.Length > 200) return BadRequest(new { message = "Подзаголовок — не длиннее 200 символов" });
            await _brand.SaveAsync(new BrandOptions { Name = name, Tagline = tagline }, User.GetUserId());
            return await Get();
        }
    }
}
