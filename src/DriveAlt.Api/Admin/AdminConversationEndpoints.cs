using System.Globalization;
using DriveAlt.Api.Auth;
using DriveAlt.Api.Chat;
using DriveAlt.Api.Data;
using DriveAlt.Api.Infrastructure;
using DriveAlt.Api.Search;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace DriveAlt.Api.Admin;

internal static class AdminConversationEndpoints
{
    private const int PageSize = 50;
    private static readonly TimeSpan MuscatOffset = TimeSpan.FromHours(4);

    public static void Map(RouteGroupBuilder admin)
    {
        // Inherit the uploader policy, then check the current database role even if the cookie's
        // role is still cached. A client-side canReviewChats flag is only a navigation hint.
        var group = admin.MapGroup("/conversations");
        group.AddEndpointFilter(async (context, next) =>
        {
            var http = context.HttpContext;
            http.Response.Headers.CacheControl = "private, no-store";
            var db = http.RequestServices.GetRequiredService<AppDb>();
            var auth = http.RequestServices.GetRequiredService<IOptions<AuthOptions>>().Value;
            var uid = http.User.RequiredUserId();
            var viewer = await db.Users.AsNoTracking().SingleOrDefaultAsync(u => u.Id == uid, http.RequestAborted);
            if (!AuthEndpoints.CanReviewChats(viewer, auth)) return Results.Forbid();
            return await next(context);
        });

        group.MapGet("/", ListAsync);
        group.MapGet("/{id:guid}", DetailAsync);
    }

    private sealed class StudentTurn
    {
        public required string UniId { get; init; }
        public required Message Message { get; init; }
    }

    private static IQueryable<StudentTurn>? StudentTurns(AppDb db, TimeProvider clock, string? date)
    {
        var messages = db.Messages.AsNoTracking();
        if (date != "all")
        {
            var day = DateOnly.FromDateTime(clock.GetUtcNow().ToOffset(MuscatOffset).DateTime);
            if (date is not null && !DateOnly.TryParseExact(date, "yyyy-MM-dd", CultureInfo.InvariantCulture,
                    DateTimeStyles.None, out day)) return null;
            if (day == DateOnly.MinValue) return null; // Local midnight would predate the first UTC instant.
            var start = new DateTimeOffset(day.ToDateTime(TimeOnly.MinValue), MuscatOffset).UtcDateTime;
            var end = start.AddDays(1);
            // A conversation can span midnight. Use the time of each turn, not the thread's creation date.
            messages = messages.Where(m => m.CreatedAt >= start && m.CreatedAt < end);
        }

        return from m in messages
               join c in db.Conversations on m.ConversationId equals c.Id
               join u in db.Users on c.UserId equals u.Id
               where u.Role == Roles.Student
               select new StudentTurn { UniId = u.UniId, Message = m };
    }

    private static async Task<IResult> ListAsync(string? date, AppDb db, TimeProvider clock, CancellationToken ct)
    {
        var turns = StudentTurns(db, clock, date);
        if (turns is null) return Results.BadRequest();

        var items = await turns.GroupBy(t => new { t.Message.ConversationId, t.UniId })
            .Select(g => new
            {
                id = g.Key.ConversationId, g.Key.UniId,
                firstAt = g.Min(t => t.Message.CreatedAt), lastAt = g.Max(t => t.Message.CreatedAt),
                messageCount = g.Count(), refusedCount = g.Count(t => t.Message.Refused),
            })
            .OrderByDescending(c => c.lastAt).ThenBy(c => c.id)
            .ToListAsync(ct);
        return Results.Ok(new { items });
    }

    private static async Task<IResult> DetailAsync(Guid id, string? date, int? page, AppDb db, TimeProvider clock,
        ResultCards cards, CancellationToken ct)
    {
        var number = page ?? 1;
        var turns = StudentTurns(db, clock, date);
        if (turns is null || number < 1 || number > int.MaxValue / PageSize) return Results.BadRequest();

        var rows = await turns.Where(t => t.Message.ConversationId == id)
            .OrderBy(t => t.Message.CreatedAt).ThenBy(t => t.Message.Id)
            .Skip((number - 1) * PageSize).Take(PageSize + 1)
            .Select(t => new
            {
                t.UniId, t.Message.Id, t.Message.Role, t.Message.Text, t.Message.Refused, t.Message.CreatedAt,
                t.Message.Results, moreCount = t.Message.More.Length, t.Message.Options,
            })
            .ToListAsync(ct);
        if (rows.Count == 0) return Results.NotFound();

        // Only include results and options visible in chat. Never expose drafts, held refs or saved state.
        var visible = rows.Take(PageSize);
        var refs = visible.SelectMany(m => m.Results).Distinct().ToList();
        var byRef = (await cards.HydrateAsync(refs, null, ct)).ToDictionary(r => r.Ref);
        var messages = visible.Select(m => new MessageDto(m.Id, m.Role, m.Text, m.Refused, m.CreatedAt,
            m.Results.Where(byRef.ContainsKey).Select(r => byRef[r]).ToList(), m.moreCount, ChatOption.Dtos(m.Options)));
        return Results.Ok(new { id, rows[0].UniId, page = number, hasMore = rows.Count > PageSize, messages });
    }
}
