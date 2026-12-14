using NUnit.Framework;
using InputFixture = DropDragGuardTests.InputFixture;

public class HoldGreatWeightTests
{
    [TestCase(0f, 0.90f, 0.80f)]
    [TestCase(0.001f, 0.90f, 0.80f)]
    [TestCase(0.045f, 0.955f, 0.833333f)]
    [TestCase(0.055f, 0.90f, 0.50f)]
    [TestCase(0.055f, 0.75f, 0.20f)]
    public void GreatWeightUsesTheLimitingGrade(float lateBy, float heldDuration, float expected)
    {
        using (var fixture = new InputFixture(GameMode.Standard))
        {
            var hold = fixture.Make<HoldNote>(1, 1f, NoteType.Hold);
            hold.Model.end_time = 2f;
            DropDragGuardTests.SetProperty(hold, nameof(HoldNote.HoldingStartTime), 1f + lateBy);
            DropDragGuardTests.SetProperty(hold, nameof(HoldNote.HeldDuration), heldDuration);

            Assert.That(hold.CalculateGrade(), Is.EqualTo(NoteGrade.Great));
            Assert.That(hold.GreatGradeWeight, Is.EqualTo(expected).Within(0.0001f));
        }
    }
}
