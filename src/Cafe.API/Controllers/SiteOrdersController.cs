using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Cafe.API.Authorization;
using Cafe.API.Data;
using Cafe.API.Extensions;
using Cafe.API.Models;
using Cafe.API.Options;
using Cafe.API.Services;
using Cafe.API.Services.Fiscal;
using Cafe.API.Services.Printing;

namespace Cafe.API.Controllers
{
    /// <summary>
    /// Заказы с сайта (доставка и самовывоз): закрывает менеджер или администратор — выбирает оплату,
    /// чек уходит в АТОЛ; отмена всего заказа — по правилам отмены блюд.
    /// </summary>
    [ApiController]
    [Route("api/site-orders")]
    [HasPermission(Permissions.ChecksAll)]
    public class SiteOrdersController : ControllerBase
    {
        public const string Source = "online";
        private static readonly string[] Handed = { OrderStatuses.Ready, OrderStatuses.OnTheWay, OrderStatuses.Delivered, OrderStatuses.Completed };

        private readonly ApplicationDbContext _context;
        private readonly FiscalService _fiscal;
        private readonly FiscalSettingsProvider _fiscalSettings;
        private readonly IOrderStatusService _statusService;
        private readonly VoidService _voids;
        private readonly YooKassaOptions _yooKassa;
        private readonly ILogger<SiteOrdersController> _logger;
        private readonly OrderPrecheckService _prechecks;
        private readonly IInventoryService _inventory;
        private readonly IOrderEventBus _events;

        public SiteOrdersController(ApplicationDbContext context, FiscalService fiscal, FiscalSettingsProvider fiscalSettings,
            IOrderStatusService statusService, VoidService voids, IOptions<YooKassaOptions> yooKassa, ILogger<SiteOrdersController> logger,
            OrderPrecheckService prechecks, IInventoryService inventory, IOrderEventBus events)
        {
            _context = context;
            _fiscal = fiscal;
            _fiscalSettings = fiscalSettings;
            _statusService = statusService;
            _voids = voids;
            _yooKassa = yooKassa.Value;
            _logger = logger;
            _prechecks = prechecks;
            _inventory = inventory;
            _events = events;
        }

        public class CloseRequest
        {
            /// <summary>cash, card; для оплаченных онлайн — online</summary>
            public string PaymentMethod { get; set; } = "cash";
            /// <summary>Скидка при закрытии (право «Скидки»): percent или amount</summary>
            public string? DiscountType { get; set; }
            public decimal? DiscountValue { get; set; }
        }

        public class CancelRequest
        {
            public string Reason { get; set; } = string.Empty;
        }

        /// <summary>Онлайн-оплату фискализирует ЮKassa, если там включены чеки; иначе — наша касса</summary>
        private bool OnlineViaAtol => !_yooKassa.SendReceipt;

        // GET: api/site-orders — заказы с сайта за последние дни: ждут закрытия и закрытые сегодня
        [HttpGet]
        public async Task<IActionResult> List([FromQuery] int days = 3)
        {
            days = Math.Clamp(days, 1, 14);
            var kitchenEnabled = (await ServiceModesProvider.GetAsync(_context)).KitchenEnabled;
            var since = DateTime.UtcNow.AddDays(-days);
            var today = DateTime.UtcNow.AddHours(-18);
            var orders = await _context.Orders.AsNoTracking().Include(o => o.OrderItems).ThenInclude(i => i.SelectedAddons)
                .Where(o => o.Source == Source && o.CheckId == null && o.CreatedAt >= since)
                .Where(o => o.PaymentMethod != "online" || o.PaymentStatus == "paid" || o.PaymentStatus == "refunded")
                .Where(o => (o.ClosedAt == null && o.Status != OrderStatuses.Cancelled) || o.ClosedAt >= today || (o.Status == OrderStatuses.Cancelled && o.CreatedAt >= today))
                .OrderByDescending(o => o.CreatedAt)
                .Take(200)
                .ToListAsync();
            var ids = orders.Select(o => o.Id).ToList();
            var receipts = await _context.FiscalReceipts.AsNoTracking().Where(r => r.OrderId != null && ids.Contains(r.OrderId.Value) && r.CheckId == null).OrderBy(r => r.Id).ToListAsync();
            var pending = await _context.OrderItemVoids.AsNoTracking().Where(v => ids.Contains(v.OrderId) && v.Status == VoidStatuses.Pending)
                .GroupBy(v => v.OrderId).Select(g => new { g.Key, Count = g.Count() }).ToDictionaryAsync(x => x.Key, x => x.Count);
            var names = await WaiterController.StaffNamesAsync(_context, orders.Select(o => o.ClosedBy));

            return Ok(orders.Select(o =>
            {
                var mine = receipts.Where(r => r.OrderId == o.Id).ToList();
                var last = mine.LastOrDefault();
                return new
                {
                    o.Id,
                    o.CreatedAt,
                    o.CustomerName,
                    o.Phone,
                    o.DeliveryType,
                    o.Address,
                    o.Status,
                    o.PaymentMethod,
                    o.PaymentStatus,
                    o.Total,
                    o.DeliveryPrice,
                    o.ManualDiscount,
                    o.Notes,
                    items = o.OrderItems.Select(i => new
                    {
                        i.DishId,
                        i.Name,
                        i.Quantity,
                        i.Price,
                        i.Weight,
                        comment = (string?)null,
                        addons = i.SelectedAddons.Select(a => new { a.AddonId, a.AddonName, a.Quantity, a.Price })
                    }),
                    o.ClosedAt,
                    closedBy = o.ClosedBy == null ? null : names.GetValueOrDefault(o.ClosedBy.Value),
                    pendingVoids = pending.GetValueOrDefault(o.Id),
                    canClose = o.ClosedAt == null && o.Status != OrderStatuses.Cancelled
                        && (Handed.Contains(o.Status) || (!kitchenEnabled && o.Status == OrderStatuses.New)),
                    fiscal = last == null ? null : new { last.Kind, last.Status, last.Error, last.FiscalDocumentNumber, sold = FiscalService.IsSold(mine) },
                };
            }));
        }

        // POST: api/site-orders/{id}/close — заказ выдан/доставлен: оплата и чек в АТОЛ
        [HttpPost("{id:int}/close")]
        public async Task<IActionResult> Close(int id, [FromBody] CloseRequest r)
        {
            var order = await _context.Orders.FirstOrDefaultAsync(o => o.Id == id);
            if (order == null || order.Source != Source || order.CheckId != null) return NotFound(new { message = "Заказ с сайта не найден" });
            if (order.Status == OrderStatuses.Cancelled) return BadRequest(new { message = "Заказ отменён" });
            if (order.ClosedAt != null) return BadRequest(new { message = "Заказ уже закрыт" });
            var kitchenEnabled = (await ServiceModesProvider.GetAsync(_context)).KitchenEnabled;
            if (!Handed.Contains(order.Status) && (kitchenEnabled || order.Status != OrderStatuses.New))
                return BadRequest(new { message = "Заказ ещё не готов — закрывают после выдачи или доставки" });
            if (await _context.OrderItemVoids.AnyAsync(v => v.OrderId == id && v.Status == VoidStatuses.Pending))
                return BadRequest(new { message = "Есть блюда, которые ждут решения кухни об отмене" });

            var method = r.PaymentMethod?.Trim().ToLowerInvariant();
            var fiscalOn = await _fiscal.EnabledAsync();
            var now = DateTime.UtcNow;

            if (order.PaymentMethod == "online")
            {
                if (order.PaymentStatus != "paid") return BadRequest(new { message = "Онлайн-оплата не прошла" });
                if (method is not ("online" or null or "")) return BadRequest(new { message = "Заказ оплачен онлайн — способ оплаты не меняется" });
            }
            else if (method is CheckPayments.Cash or CheckPayments.Card)
            {
                order.PaymentMethod = method;
                order.PaymentStatus = "paid";
                order.PaidAt = now;
            }
            else return BadRequest(new { message = "Выберите способ оплаты" });

            // Скидка при закрытии (не для оплаченных онлайн — сумма уже списана)
            if (r.DiscountValue is > 0 && !string.IsNullOrEmpty(r.DiscountType))
            {
                if (order.PaymentMethod == "online") return BadRequest(new { message = "Заказ оплачен онлайн — скидку уже не дать" });
                if (!User.HasPermission(Permissions.Discounts)) return StatusCode(403, new { message = "Нет права добавлять скидки" });
                if (WaiterController.ValidateDiscount(new WaiterController.DiscountRequest { Type = r.DiscountType, Value = r.DiscountValue }) is { } derr)
                    return BadRequest(new { message = derr });
                var goods = order.Total - order.DeliveryPrice;
                var d = DiscountTypes.Of(r.DiscountType, r.DiscountValue, Math.Max(0, goods));
                order.ManualDiscount += d;
                order.ManualDiscountBy = User.GetUserId();
                order.DiscountAmount += d;
                order.Total -= d;
            }

            order.ClosedAt = now;
            order.ClosedBy = User.GetUserId();
            await _context.SaveChangesAsync();

            // Заказ закрыт — финальный статус, если курьер или кухня его ещё не поставили
            var final = order.DeliveryType == "Доставка" ? OrderStatuses.Delivered : OrderStatuses.Completed;
            if (!OrderStatuses.IsCompleted(order.Status)) await _statusService.ChangeStatusAsync(order, final);

            _logger.LogInformation("📦 Заказ с сайта #{OrderId} закрыт: {Total} ₽ ({Method}), закрыл {User}", id, order.Total, order.PaymentMethod, User.GetUserId());

            if (order.PaymentMethod == "online" && !OnlineViaAtol)
                return Ok(new { id, fiscal = (object?)null, fiscalSkipped = "yookassa" });
            if (!fiscalOn)
                return Ok(new { id, fiscal = (object?)null, fiscalSkipped = "disabled" });
            return Ok(new { id, fiscal = await SellAsync(id), fiscalSkipped = (string?)null });
        }

        // PUT: api/site-orders/{id}/edit — исправить состав закрытого заказа с возвратом старого чека
        [HttpPut("{id:int}/edit")]
        public async Task<IActionResult> EditClosed(int id, [FromBody] PosController.PosOrderRequest request)
        {
            await using var tx = await _context.Database.BeginTransactionAsync();
            _ = await _context.Orders.FromSqlInterpolated($"SELECT * FROM orders WHERE id = {id} FOR UPDATE")
                .Select(order => order.Id).FirstOrDefaultAsync();
            var order = await _context.Orders.Include(o => o.OrderItems).ThenInclude(i => i.SelectedAddons)
                .FirstOrDefaultAsync(o => o.Id == id && o.Source == Source && o.CheckId == null);
            if (order == null) return NotFound(new { message = "Заказ с сайта не найден" });
            if (order.ClosedAt == null || order.PaymentStatus != "paid" || order.Status == OrderStatuses.Cancelled)
                return Conflict(new { message = "Редактировать можно только закрытый оплаченный заказ" });
            if (order.PaymentMethod is not (CheckPayments.Cash or CheckPayments.Card))
                return Conflict(new { message = "Онлайн-заказ нельзя редактировать здесь: оплату и новый чек нужно проводить через ЮKassa" });
            var payment = request.PaymentMethod?.Trim().ToLowerInvariant();
            if (payment is not (CheckPayments.Cash or CheckPayments.Card))
                return BadRequest(new { message = "Выберите наличные или карту" });
            if (await _context.OrderItemVoids.AnyAsync(v => v.OrderId == id && v.Status == VoidStatuses.Pending))
                return Conflict(new { message = "Сначала завершите ожидающие отмены блюд" });
            if (request.Items.Count is 0 or > 100 || request.Items.Any(i => i.Quantity is <= 0 or > 99 || i.Addons.Any(a => a.Quantity is <= 0 or > 20)))
                return BadRequest(new { message = "Проверьте состав и количество позиций" });

            var (built, goodsTotal, buildError) = await PosController.BuildItemsAsync(_context, request.Items, order.DeliveryType);
            if (buildError != null) return BadRequest(new { message = buildError });
            var discount = 0m;
            if (request.DiscountValue is > 0 && !string.IsNullOrEmpty(request.DiscountType))
            {
                if (!User.HasPermission(Permissions.Discounts)) return StatusCode(403, new { message = "Нет права добавлять скидки" });
                if (WaiterController.ValidateDiscount(new WaiterController.DiscountRequest { Type = request.DiscountType, Value = request.DiscountValue }) is { } discountError)
                    return BadRequest(new { message = discountError });
                discount = DiscountTypes.Of(request.DiscountType, request.DiscountValue, goodsTotal);
            }

            var receipts = await _context.FiscalReceipts.AsNoTracking().Where(r => r.OrderId == id && r.CheckId == null).OrderBy(r => r.Id).ToListAsync();
            if (receipts.LastOrDefault()?.Status == FiscalStatuses.Processing)
                return Conflict(new { message = "Касса ещё не ответила по предыдущему чеку — сначала проверьте его" });
            var fiscalOn = await _fiscal.EnabledAsync();
            object? returned = null;
            if (FiscalService.IsSold(receipts))
            {
                if (!fiscalOn) return Conflict(new { message = "Старый чек уже пробит, но онлайн-касса выключена" });
                FiscalReceipt ret;
                try { ret = await _fiscal.PrintAsync(id, FiscalKinds.Return, User.GetUserId(), HttpContext.RequestAborted, OnlineViaAtol); }
                catch (FiscalException ex)
                {
                    await tx.CommitAsync();
                    return Conflict(new { message = $"Чек возврата не пробит — заказ не изменён: {ex.Message}" });
                }
                if (ret.Status != FiscalStatuses.Done)
                {
                    await tx.CommitAsync();
                    return Conflict(new { message = ret.Status == FiscalStatuses.Processing
                        ? "Касса не ответила на возврат. Заказ не изменён — проверьте чек и повторите"
                        : $"Чек возврата не пробит: {ret.Error ?? "ошибка кассы"}. Заказ не изменён", returned = FiscalController.View(ret) });
                }
                returned = FiscalController.View(ret);
            }

            var previousStatus = order.Status;
            await _inventory.OnOrderStatusChangedAsync(order, previousStatus, OrderStatuses.Cancelled);
            _context.OrderItems.RemoveRange(order.OrderItems);
            order.OrderItems = built!;
            order.ManualDiscount = discount;
            order.ManualDiscountBy = discount > 0 ? User.GetUserId() : null;
            order.DiscountAmount = discount;
            order.Total = goodsTotal + order.DeliveryPrice - discount;
            order.Notes = string.IsNullOrWhiteSpace(request.Comment) ? null : request.Comment.Trim();
            order.PaymentMethod = payment;
            order.PaidAt = DateTime.UtcNow;
            order.ClosedAt = order.PaidAt;
            order.ClosedBy = User.GetUserId();
            await _context.SaveChangesAsync();
            await _inventory.OnOrderStatusChangedAsync(order, OrderStatuses.Cancelled, previousStatus);
            await _context.SaveChangesAsync();
            _events.Publish(new OrderEvent("updated", order.Id, order.UserId, order.Status, null, DateTime.UtcNow));
            await tx.CommitAsync();

            object? fiscal = null;
            if (fiscalOn && order.Total > 0)
            {
                try { fiscal = FiscalController.View(await _fiscal.PrintAsync(id, FiscalKinds.Sell, User.GetUserId(), HttpContext.RequestAborted, OnlineViaAtol)); }
                catch (FiscalException ex) { fiscal = new { status = FiscalStatuses.Error, error = ex.Message }; }
            }
            return Ok(new { order.Id, order.Total, order.PaymentMethod, order.PaymentStatus, returned, fiscal,
                fiscalSkipped = fiscalOn ? null : "disabled" });
        }

        // POST: api/site-orders/{id}/fiscal — пробить (повторить) чек по закрытому заказу
        [HttpPost("{id:int}/fiscal")]
        public async Task<IActionResult> Fiscal(int id)
        {
            var order = await _context.Orders.AsNoTracking().FirstOrDefaultAsync(o => o.Id == id);
            if (order == null || order.Source != Source) return NotFound(new { message = "Заказ с сайта не найден" });
            if (order.ClosedAt == null) return BadRequest(new { message = "Сначала закройте заказ" });
            return Ok(await SellAsync(id));
        }

        // POST: api/site-orders/{id}/precheck — повторно распечатать гостевой предчек
        [HttpPost("{id:int}/precheck")]
        public async Task<IActionResult> Precheck(int id)
        {
            var order = await _context.Orders.AsNoTracking().FirstOrDefaultAsync(o => o.Id == id);
            if (order == null || order.Source != Source || order.CheckId != null)
                return NotFound(new { message = "Заказ с сайта не найден" });
            if (order.Status == OrderStatuses.Cancelled)
                return BadRequest(new { message = "Нельзя напечатать предчек отменённого заказа" });
            try
            {
                var jobId = await _prechecks.EnqueueAsync(id, User.GetUserId());
                return Ok(new { jobId });
            }
            catch (InvalidOperationException ex)
            {
                return BadRequest(new { message = ex.Message });
            }
        }

        private async Task<object> SellAsync(int id)
        {
            try { return FiscalController.View(await _fiscal.PrintAsync(id, FiscalKinds.Sell, User.GetUserId(), HttpContext.RequestAborted, OnlineViaAtol)); }
            catch (FiscalException ex) { return new { status = FiscalStatuses.Error, error = ex.Message }; }
        }

        // POST: api/site-orders/{id}/cancel — отменить весь заказ: каждое блюдо по правилам отмены
        // (не приняли — сразу; приняли или готовят — ждём кухню; готово или отдано — со списанием).
        // Чек уже пробит — сначала чек возврата; онлайн-оплата возвращается при отмене заказа
        [HttpPost("{id:int}/cancel")]
        public async Task<IActionResult> Cancel(int id, [FromBody] CancelRequest r)
        {
            var reason = r.Reason?.Trim() ?? "";
            if (reason.Length == 0) return BadRequest(new { message = "Укажите причину" });
            var order = await _context.Orders.Include(o => o.OrderItems).FirstOrDefaultAsync(o => o.Id == id);
            if (order == null || order.Source != Source || order.CheckId != null) return NotFound(new { message = "Заказ с сайта не найден" });
            if (order.Status == OrderStatuses.Cancelled) return BadRequest(new { message = "Заказ уже отменён" });

            object? returned = null;
            var receipts = await _context.FiscalReceipts.AsNoTracking().Where(x => x.OrderId == id && x.CheckId == null).OrderBy(x => x.Id).ToListAsync();
            if (receipts.LastOrDefault()?.Status == FiscalStatuses.Processing)
                return BadRequest(new { message = "Касса ещё не ответила по чеку этого заказа — сначала проверьте его" });
            if (FiscalService.IsSold(receipts))
            {
                FiscalReceipt ret;
                try { ret = await _fiscal.PrintAsync(id, FiscalKinds.Return, User.GetUserId(), HttpContext.RequestAborted, OnlineViaAtol); }
                catch (FiscalException ex) { return BadRequest(new { message = $"Чек возврата не пробит: {ex.Message}. Заказ не отменён" }); }
                if (ret.Status != FiscalStatuses.Done)
                    return BadRequest(new { message = $"Чек возврата не пробит: {ret.Error ?? "касса не ответила"}. Заказ не отменён", returned = FiscalController.View(ret) });
                returned = FiscalController.View(ret);
            }

            int done, pending;
            try { (done, pending) = await _voids.CancelAllAsync(order.OrderItems.Select(i => i.Id), reason, User.GetUserId()); }
            catch (VoidService.VoidException ex) { return BadRequest(new { message = ex.Message }); }
            var status = await _context.Orders.Where(o => o.Id == id).Select(o => o.Status).FirstAsync();
            if (status == OrderStatuses.Cancelled && order.PaymentStatus == "paid"
                && order.PaymentMethod is CheckPayments.Cash or CheckPayments.Card)
            {
                order.PaymentStatus = "refunded";
            }
            if (status == OrderStatuses.Cancelled && order.PaymentStatus == "refunded")
            {
                order.RefundedAt ??= DateTime.UtcNow;
                order.RefundedBy = User.GetUserId();
                order.RefundReason = reason;
                await _context.SaveChangesAsync();
            }
            _logger.LogInformation("🗑 Заказ с сайта #{OrderId} отменяется ({Reason}): убрано {Done}, ждёт кухню {Pending}", id, reason, done, pending);
            return Ok(new { cancelled = status == OrderStatuses.Cancelled, done, pending, returned });
        }
    }
}
