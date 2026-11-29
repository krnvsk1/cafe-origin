using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.EntityFrameworkCore;
using Cafe.API.Data;
using Cafe.API.Models;

namespace Cafe.API.Services;

public sealed class ServiceModes
{
    public bool PosEnabled { get; set; } = true;
    public bool WaiterEnabled { get; set; } = true;
    public bool KitchenEnabled { get; set; } = true;
}

public enum ServiceModeFeature { Pos, Waiter, Kitchen }

public static class ServiceModesProvider
{
    public const string Key = "service_modes";
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public static async Task<ServiceModes> GetAsync(ApplicationDbContext db)
    {
        var row = await db.AppSettings.AsNoTracking().FirstOrDefaultAsync(x => x.Key == Key);
        if (row == null) return new ServiceModes();
        try { return JsonSerializer.Deserialize<ServiceModes>(row.Value, Json) ?? new ServiceModes(); }
        catch (JsonException) { return new ServiceModes(); }
    }

    public static async Task SaveAsync(ApplicationDbContext db, ServiceModes modes, int? userId)
    {
        var row = await db.AppSettings.FirstOrDefaultAsync(x => x.Key == Key);
        if (row == null)
        {
            row = new AppSetting { Key = Key };
            db.AppSettings.Add(row);
        }
        row.Value = JsonSerializer.Serialize(modes, Json);
        row.UpdatedAt = DateTime.UtcNow;
        row.UpdatedByUserId = userId;
        await db.SaveChangesAsync();
    }

    public static bool IsEnabled(ServiceModes modes, ServiceModeFeature feature) => feature switch
    {
        ServiceModeFeature.Pos => modes.PosEnabled,
        ServiceModeFeature.Waiter => modes.WaiterEnabled,
        ServiceModeFeature.Kitchen => modes.KitchenEnabled,
        _ => false
    };
}

[AttributeUsage(AttributeTargets.Class | AttributeTargets.Method)]
public sealed class RequireServiceModeAttribute : TypeFilterAttribute
{
    public RequireServiceModeAttribute(ServiceModeFeature feature) : base(typeof(RequireServiceModeFilter)) =>
        Arguments = new object[] { feature };
}

public sealed class RequireServiceModeFilter(ApplicationDbContext db, ServiceModeFeature feature) : IAsyncActionFilter
{
    public async Task OnActionExecutionAsync(ActionExecutingContext context, ActionExecutionDelegate next)
    {
        var modes = await ServiceModesProvider.GetAsync(db);
        if (!ServiceModesProvider.IsEnabled(modes, feature))
        {
            context.Result = new NotFoundObjectResult(new { message = "Этот режим обслуживания отключён в настройках заведения" });
            return;
        }
        await next();
    }
}
