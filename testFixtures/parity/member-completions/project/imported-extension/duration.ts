class TimeSpan(val ms: number)
export val number.seconds => TimeSpan(this * 1000)