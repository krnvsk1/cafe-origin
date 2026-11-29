using Microsoft.EntityFrameworkCore;
using Cafe.API.Data;
using Cafe.API.Models;
using Cafe.API.Services;

namespace Cafe.API.Services.Printing;

public sealed class OrderPrecheckService(ApplicationDbContext db, PrintService print, BrandSettingsProvider brand)
{
    public async Task<int> EnqueueAsync(int orderId, int? userId)
    {
        var settings = await print.SettingsAsync();
        if (!settings.Enabled)
            throw new InvalidOperationException("Принтер счетов не настроен — включите его в «Настройке интеграций» → «Принтер счетов»");

        var order = await db.Orders.Include(x => x.OrderItems).ThenInclude(x => x.SelectedAddons)
            .FirstOrDefaultAsync(x => x.Id == orderId);
        if (order == null) throw new InvalidOperationException("Заказ не найден");
        if (order.Status == OrderStatuses.Cancelled)
            throw new InvalidOperationException("Нельзя напечатать предчек отменённого заказа");

        var lines = order.OrderItems.Where(x => x.Quantity > 0).Select(item =>
        {
            var addons = item.SelectedAddons.Select(addon => addon.Quantity > 1
                ? $"{addon.AddonName} x{addon.Quantity}" : addon.AddonName).ToList();
            var name = addons.Count == 0 ? item.Name : $"{item.Name} + {string.Join(", ", addons)}";
            var unit = item.Price + item.SelectedAddons.Sum(addon => addon.Price * addon.Quantity);
            return new PrecheckLine(name, item.Quantity, unit, unit * item.Quantity);
        }).ToList();
        if (lines.Count == 0) throw new InvalidOperationException("В заказе нет блюд");

        var adjustments = new List<PrecheckAdjustment>();
        if (order.DiscountAmount > 0) adjustments.Add(new PrecheckAdjustment("Скидка", -order.DiscountAmount));
        var points = await db.UserPointsTransactions.AsNoTracking()
            .Where(x => x.OrderId == order.Id && x.Type == "spent").SumAsync(x => (decimal?)x.Amount) ?? 0;
        if (points < 0) adjustments.Add(new PrecheckAdjustment("Оплачено баллами", points));
        if (order.DeliveryPrice > 0) adjustments.Add(new PrecheckAdjustment("Доставка", order.DeliveryPrice));

        var data = new PrecheckData((await brand.GetAsync()).DisplayName, "", $"заказ №{order.Id}", null, null,
            order.CreatedAt, DateTime.UtcNow, lines, settings.Footer, Title: "Счёт для гостя",
            Adjustments: adjustments, Info: new[] { order.DeliveryType, order.Address });
        var job = await print.EnqueueAsync("precheck", order.Id, $"Предчек: заказ №{order.Id}", PrintService.Precheck(settings, data), userId);
        return job.Id;
    }

    public async Task<int?> EnqueueOnceAsync(int orderId, int? userId)
    {
        var exists = await db.PrintJobs.AnyAsync(x => x.Kind == "precheck" && x.CheckId == orderId);
        return exists ? null : await EnqueueAsync(orderId, userId);
    }
}
